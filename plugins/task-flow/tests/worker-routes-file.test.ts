// Part A (#51) dynamic tests: strict parse/validate (duplicate keys, injection shapes, unknown
// version), exact-byte revision with same-mtime hot reload, forced CAS, `0600` atomic replace, safe
// stale-lock reclamation (dead vs. live vs. cross-host), cleanup on write failure, symlink refusal,
// and a real two-process contention run. All fixtures are neutral synthetic values.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, test } from 'node:test'
import {
  WORKER_ROUTES_RECLAIM_LOCK_SUFFIX,
  readWorkerRoutesFile,
  saveWorkerRoutesAtomic,
  validateWorkerRoutes,
} from '../src/worker-routes-file.ts'
import { PLUGIN_KEY } from '../src/board-file.ts'
import {
  WORKER_ROUTE_MODEL_MAX_LENGTH,
  WORKER_ROUTES_FILE_NAME,
  WORKER_ROUTES_REVISION_ABSENT,
  WORKER_ROUTES_V1_EXAMPLE,
  WORKER_ROUTES_V1_EXAMPLE_JSON,
  WORKER_ROUTES_V1_EXAMPLE_REVISION,
  isWorkerRouteVariantEffortConflict,
} from '../src/protocol.ts'

const MODULE_SRC = fileURLToPath(new URL('../src/worker-routes-file.ts', import.meta.url))
const ROOT = mkdtempSync(join(tmpdir(), 'task-flow-worker-routes-file-'))
after(() => rmSync(ROOT, { recursive: true, force: true }))

let caseNo = 0
function freshDir(): string {
  const dir = join(ROOT, `case-${caseNo++}`)
  mkdirSync(dir)
  return dir
}
const sha256 = (text: string): string => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')

/** A pid that is guaranteed dead (spawn a child, wait for its exit) so a stale lock is reclaimable. */
async function deadPid(): Promise<number> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
    const pid = child.pid ?? 0
    await new Promise<void>((resolve) => child.on('exit', () => resolve()))
    try {
      process.kill(pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ESRCH') return pid
    }
  }
  throw new Error('could not obtain a dead pid for the stale-lock fixture')
}

/* ---------------------------------------------------------------------------------------------- */
/* validateWorkerRoutes                                                                            */
/* ---------------------------------------------------------------------------------------------- */

test('validateWorkerRoutes accepts the canonical v1 example as object or text and normalizes identically', () => {
  for (const raw of [WORKER_ROUTES_V1_EXAMPLE, WORKER_ROUTES_V1_EXAMPLE_JSON]) {
    const result = validateWorkerRoutes(raw)
    assert.equal(result.ok, true)
    assert.equal(JSON.stringify(result.document), WORKER_ROUTES_V1_EXAMPLE_JSON)
  }
})

test('validateWorkerRoutes rejects duplicate keys anywhere in the raw text', () => {
  const topDup = '{"schemaVersion":1,"schemaVersion":1,"profiles":{"default":{"agent":"example"}}}'
  const profileDup = '{"schemaVersion":1,"profiles":{"default":{"agent":"example"},"default":{"agent":"other"}}}'
  const fieldDup = '{"schemaVersion":1,"profiles":{"default":{"agent":"example","agent":"other"}}}'
  for (const raw of [topDup, profileDup, fieldDup]) {
    const result = validateWorkerRoutes(raw)
    assert.equal(result.ok, false)
    assert.ok(result.issues.some((issue) => issue.code === 'duplicate_key'), raw)
  }
})

test('validateWorkerRoutes blocks empty names, unknown fields, wrong types and missing default', () => {
  const cases: Array<{ raw: unknown; code: string }> = [
    { raw: { schemaVersion: 1, profiles: { review: { agent: 'example' } } }, code: 'missing_default' },
    { raw: { schemaVersion: 1, profiles: {} }, code: 'missing_default' },
    { raw: { schemaVersion: 1, profiles: { '': { agent: 'example' }, default: { agent: 'example' } } }, code: 'empty_name' },
    { raw: { schemaVersion: 1, profiles: { default: { agent: 'example' } }, extra: true }, code: 'unknown_field' },
    { raw: { schemaVersion: 1, profiles: { default: { agent: 'example', bogus: 1 } } }, code: 'unknown_field' },
    { raw: { schemaVersion: 1, profiles: [] }, code: 'wrong_type' },
    { raw: { schemaVersion: '1', profiles: { default: { agent: 'example' } } }, code: 'wrong_type' },
    { raw: { schemaVersion: 1, profiles: { default: { agent: 5 } } }, code: 'wrong_type' },
    { raw: 'not json', code: 'wrong_type' },
  ]
  for (const { raw, code } of cases) {
    const result = validateWorkerRoutes(raw)
    assert.equal(result.ok, false, JSON.stringify(raw))
    assert.ok(result.issues.some((issue) => issue.code === code), `${code} in ${JSON.stringify(raw)}`)
  }
})

test('validateWorkerRoutes blocks injection shapes: control chars, option disguise, paths and credentials', () => {
  const invalidProfiles: Array<{ rule: Record<string, unknown>; code: string }> = [
    { rule: { agent: 'exa\u0000mple' }, code: 'control_char' },
    { rule: { agent: '--agent=/bin/sh' }, code: 'option_disguise' },
    { rule: { agent: '/usr/bin/evil' }, code: 'path' },
    { rule: { agent: 'example', model: '/etc/passwd' }, code: 'path' },
    { rule: { agent: 'example', model: 'a/../../b' }, code: 'path' },
    { rule: { agent: 'example', model: 'sk-' + 'a'.repeat(24) }, code: 'credential' },
    { rule: { agent: 'example', model: '--flag' }, code: 'option_disguise' },
  ]
  for (const { rule, code } of invalidProfiles) {
    const result = validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: 'example' }, probe: rule } })
    assert.equal(result.ok, false, JSON.stringify(rule))
    assert.ok(result.issues.some((issue) => issue.code === code), `${code} in ${JSON.stringify(rule)}`)
  }
})

test('validateWorkerRoutes rules on effort: needs a model, empty optionals are omitted, slash ids kept', () => {
  const noModel = validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: 'example', effort: 'high' } } })
  assert.equal(noModel.ok, false)
  assert.ok(noModel.issues.some((issue) => issue.code === 'effort_without_model'))

  const emptyModelWithEffort = validateWorkerRoutes({
    schemaVersion: 1,
    profiles: { default: { agent: 'example', model: '', effort: 'high' } },
  })
  assert.equal(emptyModelWithEffort.ok, false)
  assert.ok(emptyModelWithEffort.issues.some((issue) => issue.code === 'effort_without_model'))

  const emptyModel = validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: 'example', model: '' } } })
  assert.equal(emptyModel.ok, true)
  assert.deepEqual(emptyModel.document?.profiles.default, { agent: 'example' })

  const slashModel = validateWorkerRoutes({
    schemaVersion: 1,
    profiles: { default: { agent: 'example', model: 'provider/group/model', effort: 'high' } },
  })
  assert.equal(slashModel.ok, true)
  assert.equal(slashModel.document?.profiles.default.model, 'provider/group/model')
})

test('validateWorkerRoutes flags a schemaVersion above the supported one as unknown_version', () => {
  const result = validateWorkerRoutes({ schemaVersion: 2, profiles: { default: { agent: 'example' } } })
  assert.equal(result.ok, false)
  assert.ok(result.issues.some((issue) => issue.code === 'unknown_version'))
})

/* ---------------------------------------------------------------------------------------------- */
/* readWorkerRoutesFile                                                                            */
/* ---------------------------------------------------------------------------------------------- */

test('readWorkerRoutesFile reports a missing file as exists:false with the absent sentinel', async () => {
  const path = join(freshDir(), 'worker-routes.json')
  const result = await readWorkerRoutesFile(path)
  assert.equal(result.exists, false)
  assert.equal(result.revision, WORKER_ROUTES_REVISION_ABSENT)
  assert.equal(result.raw, undefined)
  assert.equal(result.document, undefined)
  assert.equal(result.corrupt, false)
  assert.equal(result.unsupportedVersion, false)
})

test('readWorkerRoutesFile hashes the exact bytes and returns the parsed document', async () => {
  const path = join(freshDir(), 'worker-routes.json')
  const text = `  ${WORKER_ROUTES_V1_EXAMPLE_JSON}\n` // extra whitespace must survive into the revision
  writeFileSync(path, text)
  const result = await readWorkerRoutesFile(path)
  assert.equal(result.exists, true)
  assert.equal(result.revision, sha256(text))
  assert.equal(result.raw, text)
  assert.equal(result.corrupt, false)
  assert.equal(result.unsupportedVersion, false)
  assert.equal(JSON.stringify(result.document), WORKER_ROUTES_V1_EXAMPLE_JSON)
  assert.equal(result.validation.ok, true)
})

test('readWorkerRoutesFile keeps a corrupt file intact but flags corrupt and returns no document', async () => {
  const path = join(freshDir(), 'worker-routes.json')
  const text = '{"schemaVersion":1,"profiles":{'
  writeFileSync(path, text)
  const result = await readWorkerRoutesFile(path)
  assert.equal(result.corrupt, true)
  assert.equal(result.document, undefined)
  assert.equal(result.revision, sha256(text))
  assert.equal(result.raw, text)
  assert.equal(result.validation.ok, false)
  assert.equal(readFileSync(path, 'utf8'), text, 'the original bytes are never touched by a read')
})

test('readWorkerRoutesFile flags an unsupported version but does not call it corrupt', async () => {
  const path = join(freshDir(), 'worker-routes.json')
  const text = '{"schemaVersion":2,"profiles":{"default":{"agent":"example"}}}'
  writeFileSync(path, text)
  const result = await readWorkerRoutesFile(path)
  assert.equal(result.exists, true)
  assert.equal(result.unsupportedVersion, true)
  assert.equal(result.corrupt, false)
  assert.equal(result.document, undefined)
  assert.ok(result.validation.issues.some((issue) => issue.code === 'unknown_version'))
})

test('readWorkerRoutesFile rejects a duplicate-key file as invalid (but not corrupt)', async () => {
  const path = join(freshDir(), 'worker-routes.json')
  const text = '{"schemaVersion":1,"profiles":{"default":{"agent":"example"},"default":{"agent":"other"}}}'
  writeFileSync(path, text)
  const result = await readWorkerRoutesFile(path)
  assert.equal(result.corrupt, false)
  assert.equal(result.document, undefined)
  assert.ok(result.validation.issues.some((issue) => issue.code === 'duplicate_key'))
})

test('a same-mtime content swap is visible on the next read (revision is content, not mtime)', async () => {
  const path = join(freshDir(), 'worker-routes.json')
  const first = '{"schemaVersion":1,"profiles":{"default":{"agent":"example"}}}'
  writeFileSync(path, first)
  const stamp = statSync(path)
  const before = await readWorkerRoutesFile(path)

  const second = '{"schemaVersion":1,"profiles":{"default":{"agent":"example-two"}}}'
  writeFileSync(path, second)
  utimesSync(path, stamp.atime, stamp.mtime) // force the identical mtime
  assert.equal(statSync(path).mtime.getTime(), stamp.mtime.getTime(), 'mtime is preserved')

  const afterSwap = await readWorkerRoutesFile(path)
  assert.notEqual(afterSwap.revision, before.revision)
  assert.equal(afterSwap.revision, sha256(second))
  assert.equal(afterSwap.document?.profiles.default.agent, 'example-two')
})

/* ---------------------------------------------------------------------------------------------- */
/* saveWorkerRoutesAtomic                                                                          */
/* ---------------------------------------------------------------------------------------------- */

function lockFiles(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.includes('.lock') || name.endsWith('.tmp'))
}

test('saveWorkerRoutesAtomic creates the file, revisits the frozen revision, writes 0600 and cleans up', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  const result = await saveWorkerRoutesAtomic({
    path,
    document: WORKER_ROUTES_V1_EXAMPLE,
    expectedRevision: WORKER_ROUTES_REVISION_ABSENT,
  })
  assert.deepEqual(result, { ok: true, revision: WORKER_ROUTES_V1_EXAMPLE_REVISION })
  assert.equal(readFileSync(path, 'utf8'), WORKER_ROUTES_V1_EXAMPLE_JSON)
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.deepEqual(lockFiles(dir), [], 'no lock or temp file is left behind')
})

test('saveWorkerRoutesAtomic enforces CAS: a stale expectedRevision is rejected and the file is untouched', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })
  const onDisk = readFileSync(path, 'utf8')

  const stale = await saveWorkerRoutesAtomic({
    path,
    document: { schemaVersion: 1, profiles: { default: { agent: 'example-two' } } },
    expectedRevision: 'deadbeef'.repeat(8),
  })
  assert.equal(stale.ok, false)
  assert.equal(stale.conflict, 'revision_mismatch')
  assert.equal(readFileSync(path, 'utf8'), onDisk)
  assert.deepEqual(lockFiles(dir), [])
})

test('an old draft cannot overwrite a value replaced externally in the meantime', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })
  const oldRevision = WORKER_ROUTES_V1_EXAMPLE_REVISION

  const replacement = '{"schemaVersion":1,"profiles":{"default":{"agent":"example-external"}}}'
  writeFileSync(path, replacement)

  const stale = await saveWorkerRoutesAtomic({
    path,
    document: { schemaVersion: 1, profiles: { default: { agent: 'example-draft' } } },
    expectedRevision: oldRevision,
  })
  assert.equal(stale.ok, false)
  assert.equal(stale.conflict, 'revision_mismatch')
  assert.equal(readFileSync(path, 'utf8'), replacement)
})

test('saveWorkerRoutesAtomic refuses an invalid document and writes nothing', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  const result = await saveWorkerRoutesAtomic({
    path,
    document: { schemaVersion: 1, profiles: {} },
    expectedRevision: WORKER_ROUTES_REVISION_ABSENT,
  })
  assert.equal(result.ok, false)
  assert.ok((result.issues ?? []).some((issue) => issue.code === 'missing_default'))
  assert.equal(existsSync(path), false)
  assert.deepEqual(lockFiles(dir), [])
})

test('saveWorkerRoutesAtomic refuses to overwrite an unsupported-version file', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  const unsupported = '{"schemaVersion":2,"profiles":{"default":{"agent":"example"}}}'
  writeFileSync(path, unsupported)
  const current = await readWorkerRoutesFile(path)

  const result = await saveWorkerRoutesAtomic({
    path,
    document: WORKER_ROUTES_V1_EXAMPLE,
    expectedRevision: current.revision,
  })
  assert.equal(result.ok, false)
  assert.equal(result.conflict, 'unsupported_version')
  assert.equal(readFileSync(path, 'utf8'), unsupported)
})

test('saveWorkerRoutesAtomic refuses to overwrite a corrupt file', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  const corrupt = 'not a document'
  writeFileSync(path, corrupt)
  const current = await readWorkerRoutesFile(path)

  const result = await saveWorkerRoutesAtomic({
    path,
    document: WORKER_ROUTES_V1_EXAMPLE,
    expectedRevision: current.revision,
  })
  assert.equal(result.ok, false)
  assert.equal(result.conflict, 'corrupt_current')
  assert.equal(readFileSync(path, 'utf8'), corrupt)
})

test('a stale lock from a dead same-host holder is reclaimed and the save succeeds', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })

  const pid = await deadPid()
  writeFileSync(`${path}.lock`, JSON.stringify({ pid, host: hostname(), token: 'stale', acquiredAt: 1 }))

  const result = await saveWorkerRoutesAtomic({
    path,
    document: {
      schemaVersion: 1,
      profiles: { default: { agent: 'example' }, review: { agent: 'example', model: 'provider/group/model' } },
    },
    expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION,
  })
  assert.equal(result.ok, true)
  assert.equal(existsSync(`${path}.lock`), false)
  const after = await readWorkerRoutesFile(path)
  assert.equal(after.document?.profiles.review.model, 'provider/group/model')
})

test('a lock held by a live same-host process is not reclaimed; the save times out and leaves it', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })
  const before = readFileSync(path, 'utf8')

  writeFileSync(`${path}.lock`, JSON.stringify({ pid: process.pid, host: hostname(), token: 'live', acquiredAt: Date.now() }))
  const result = await saveWorkerRoutesAtomic(
    {
      path,
      document: { schemaVersion: 1, profiles: { default: { agent: 'example-two' } } },
      expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION,
    },
    { lockWaitMs: 150, lockRetryMs: 20 },
  )
  assert.equal(result.ok, false)
  assert.equal(existsSync(`${path}.lock`), true, 'a live holder lock is respected')
  assert.equal(readFileSync(path, 'utf8'), before)
})

test('a cross-host lock is never reclaimed even when its pid is dead', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })

  const pid = await deadPid()
  writeFileSync(`${path}.lock`, JSON.stringify({ pid, host: 'definitely-another-host', token: 'x', acquiredAt: 1 }))
  const result = await saveWorkerRoutesAtomic(
    {
      path,
      document: { schemaVersion: 1, profiles: { default: { agent: 'example-two' } } },
      expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION,
    },
    { lockWaitMs: 120, lockRetryMs: 20 },
  )
  assert.equal(result.ok, false)
  assert.equal(existsSync(`${path}.lock`), true)
})

test('a structurally invalid lock record is never reclaimed', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })

  writeFileSync(`${path}.lock`, 'not-a-lock-record')
  const result = await saveWorkerRoutesAtomic(
    {
      path,
      document: { schemaVersion: 1, profiles: { default: { agent: 'example-two' } } },
      expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION,
    },
    { lockWaitMs: 120, lockRetryMs: 20 },
  )
  assert.equal(result.ok, false)
  assert.equal(existsSync(`${path}.lock`), true)
})

test('a write failure returns not-ok and leaves neither a temp file nor a lock behind', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  // Force the atomic temp path to be un-creatable (a token with a separator) after the lock is taken
  // and the current revision is verified as absent.
  const result = await saveWorkerRoutesAtomic(
    { path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT },
    { token: () => 'bad/token' },
  )
  assert.equal(result.ok, false)
  assert.match(result.message ?? '', /写入失败/)
  assert.equal(existsSync(path), false)
  assert.deepEqual(lockFiles(dir), [], 'the lock and any temp file are cleaned up on failure')
})

test('saveWorkerRoutesAtomic refuses to write through a symlink and never mutates its target', async () => {
  const dir = freshDir()
  const real = join(dir, 'real.json')
  const link = join(dir, 'worker-routes.json')
  writeFileSync(real, WORKER_ROUTES_V1_EXAMPLE_JSON)
  symlinkSync(real, link)

  const result = await saveWorkerRoutesAtomic({
    path: link,
    document: { schemaVersion: 1, profiles: { default: { agent: 'example-two' } } },
    expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION,
  })
  assert.equal(result.ok, false)
  assert.match(result.message ?? '', /符号链接/)
  assert.ok(lstatSync(link).isSymbolicLink(), 'the symlink is untouched')
  assert.equal(readFileSync(real, 'utf8'), WORKER_ROUTES_V1_EXAMPLE_JSON, 'the target content is untouched')
  assert.deepEqual(lockFiles(dir).filter((name) => name.includes('.lock')), [])
})

/* ---------------------------------------------------------------------------------------------- */
/* two/three real processes contending on the same revision                                        */
/* ---------------------------------------------------------------------------------------------- */

function writeSaveHelper(dir: string): string {
  const helper = join(dir, `save-helper-${caseNo++}.mts`)
  writeFileSync(
    helper,
    [
      "import { pathToFileURL } from 'node:url'",
      'const [, , moduleSrc, target, expected, barrierAt, documentJson] = process.argv',
      'const mod = await import(pathToFileURL(moduleSrc).href)',
      'const delay = Number(barrierAt) - Date.now()',
      'if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))',
      'const document = JSON.parse(documentJson)',
      'try {',
      '  const result = await mod.saveWorkerRoutesAtomic({ path: target, document, expectedRevision: expected })',
      '  process.stdout.write(JSON.stringify(result))',
      '} catch (error) {',
      '  process.stdout.write(JSON.stringify({ thrown: String((error && error.message) || error) }))',
      '}',
      '',
    ].join('\n'),
  )
  return helper
}

function runChild(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('child timed out'))
    }, 15000)
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => (err += chunk))
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(out)
      else reject(new Error(`child exited ${code}: ${err}`))
    })
  })
}

test('two processes saving the same expectedRevision: exactly one wins, the other gets a CAS conflict', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  const helper = writeSaveHelper(dir)

  const barrier = String(Date.now() + 400)
  const documentJson = JSON.stringify(WORKER_ROUTES_V1_EXAMPLE)
  const runner = (): Promise<string> => runChild([helper, MODULE_SRC, path, WORKER_ROUTES_REVISION_ABSENT, barrier, documentJson])

  const results = (await Promise.all([runner(), runner()])).map((text) => JSON.parse(text) as Record<string, unknown>)
  const wins = results.filter((result) => result.ok === true)
  const conflicts = results.filter((result) => result.ok === false && result.conflict === 'revision_mismatch')
  assert.equal(wins.length, 1, `exactly one writer wins: ${JSON.stringify(results)}`)
  assert.equal(conflicts.length, 1, `the other gets revision_mismatch: ${JSON.stringify(results)}`)
  assert.deepEqual(wins[0], { ok: true, revision: WORKER_ROUTES_V1_EXAMPLE_REVISION })

  assert.equal(readFileSync(path, 'utf8'), WORKER_ROUTES_V1_EXAMPLE_JSON)
  assert.deepEqual(lockFiles(dir), [], 'no lock or temp file survives the contention')
})

/* ---------------------------------------------------------------------------------------------- */
/* rework regression: #1 three-way stale-lock reclaim, #10 credential/path/profile rules           */
/* ---------------------------------------------------------------------------------------------- */

test('three processes reclaiming one stale lock: exactly one wins, no double writer', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })

  const pid = await deadPid()
  writeFileSync(`${path}.lock`, JSON.stringify({ pid, host: hostname(), token: 'stale-third', acquiredAt: 1 }))

  const helper = writeSaveHelper(dir)
  const barrier = String(Date.now() + 500)
  // A DIFFERENT document than the current file, so a real winner changes the revision and every other
  // process must observe a CAS conflict — a double winner would wrongly write twice.
  const nextDocument = {
    schemaVersion: 1 as const,
    profiles: { default: { agent: 'example' }, review: { agent: 'example', model: 'provider/group/model' } },
  }
  const documentJson = JSON.stringify(nextDocument)
  const runner = (): Promise<string> =>
    runChild([helper, MODULE_SRC, path, WORKER_ROUTES_V1_EXAMPLE_REVISION, barrier, documentJson])

  const results = (await Promise.all([runner(), runner(), runner()])).map((text) => JSON.parse(text) as Record<string, unknown>)
  const wins = results.filter((result) => result.ok === true)
  const conflicts = results.filter((result) => result.ok === false && result.conflict === 'revision_mismatch')
  assert.equal(wins.length, 1, `exactly one writer wins: ${JSON.stringify(results)}`)
  assert.equal(conflicts.length, 2, `the other two get revision_mismatch: ${JSON.stringify(results)}`)
  assert.equal(
    readFileSync(path, 'utf8'),
    JSON.stringify(nextDocument),
    'the file holds exactly the single winner\'s document',
  )
  assert.deepEqual(lockFiles(dir), [], 'no lock, guard or temp file survives the contention')
})

test('a stale lock is not reclaimed while the reclaimer guard is held by someone else', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })

  const dead = await deadPid()
  writeFileSync(`${path}.lock`, JSON.stringify({ pid: dead, host: hostname(), token: 'stale-guard', acquiredAt: 1 }))
  writeFileSync(`${path}.lock${WORKER_ROUTES_RECLAIM_LOCK_SUFFIX}`, 'guard-held-by-other')

  const result = await saveWorkerRoutesAtomic(
    {
      path,
      document: { schemaVersion: 1, profiles: { default: { agent: 'example-two' } } },
      expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION,
    },
    { lockWaitMs: 150, lockRetryMs: 20 },
  )
  assert.equal(result.ok, false)
  assert.equal(existsSync(`${path}.lock`), true, 'the stale lock is untouched while the guard is busy')
})

test('a long legitimate model id with a slash, mixed case and digits is not mistaken for a credential', () => {
  const model = 'provider/GroupModel-V2-123456789012345678901234567890'
  const result = validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: 'example', model } } })
  assert.equal(result.ok, true)
  assert.equal(result.document?.profiles.default.model, model)
})

test('home-directory shorthand paths are rejected in agent, model and profile name', () => {
  assert.ok(
    validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: '~/evil' } } }).issues.some((issue) => issue.code === 'path'),
    'agent ~ path',
  )
  assert.ok(
    validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: 'example', model: '~/secret' } } }).issues.some(
      (issue) => issue.code === 'path',
    ),
    'model ~ path',
  )
  assert.ok(
    validateWorkerRoutes({ schemaVersion: 1, profiles: { '~/p': { agent: 'example' }, default: { agent: 'example' } } }).issues.some(
      (issue) => issue.code === 'path',
    ),
    'profile name ~ path',
  )
})

test('profile names reject surrounding spaces, over-128 length, option disguise and credentials', () => {
  const spaced = validateWorkerRoutes({ schemaVersion: 1, profiles: { ' default ': { agent: 'example' }, default: { agent: 'example' } } })
  assert.ok(spaced.issues.some((issue) => issue.path === 'profiles. default ' && issue.message.includes('首尾空格')))

  const longName = 'p'.repeat(129)
  const tooLong = validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: 'example' }, [longName]: { agent: 'example' } } })
  assert.ok(tooLong.issues.some((issue) => issue.path === `profiles.${longName}` && issue.message.includes('128')))

  const ok128 = 'p'.repeat(128)
  const atLimit = validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: 'example' }, [ok128]: { agent: 'example' } } })
  assert.equal(atLimit.ok, true, '128 characters is still allowed')

  assert.ok(
    validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: 'example' }, '--x': { agent: 'example' } } }).issues.some(
      (issue) => issue.code === 'option_disguise',
    ),
    'option disguise profile name',
  )
  const credentialName = 'sk-' + 'a'.repeat(24)
  assert.ok(
    validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: 'example' }, [credentialName]: { agent: 'example' } } }).issues.some(
      (issue) => issue.code === 'credential',
    ),
    'credential profile name',
  )
})

test('whitespace-only optional values are rejected instead of silently omitted', () => {
  assert.ok(
    validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: 'example', model: '   ' } } }).issues.some(
      (issue) => issue.code === 'option_disguise',
    ),
    'whitespace-only model',
  )
  assert.ok(
    validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: 'example', model: 'provider/x', effort: '\u0000' } } }).issues.some(
      (issue) => issue.code === 'control_char',
    ),
    'control-only effort',
  )
})

/* ---------------------------------------------------------------------------------------------- */
/* rework regression: #2 structural + UTF-8 corruption protection                                 */
/* ---------------------------------------------------------------------------------------------- */

test('readWorkerRoutesFile treats invalid UTF-8 bytes as corrupt and never swallows them', async () => {
  const path = join(freshDir(), 'worker-routes.json')
  const good = Buffer.from('{"schemaVersion":1,"profiles":{"default":{"agent":"exa', 'utf8')
  const bytes = Buffer.concat([good, Buffer.from([0xff]), Buffer.from('mple"}}}', 'utf8')])
  writeFileSync(path, bytes)
  const result = await readWorkerRoutesFile(path)
  assert.equal(result.corrupt, true)
  assert.equal(result.raw, undefined, 'a lossy decode is not presented as the raw text')
  assert.equal(result.document, undefined)
  assert.equal(result.revision, createHash('sha256').update(bytes).digest('hex'))
  assert.equal(readFileSync(path).equals(bytes), true, 'the original bytes are untouched')
})

test('saveWorkerRoutesAtomic refuses to overwrite a structurally-invalid (missing default) current', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  const invalid = '{"schemaVersion":1,"profiles":{}}'
  writeFileSync(path, invalid)
  const current = await readWorkerRoutesFile(path)
  assert.equal(current.corrupt, false, 'it is parseable, not corrupt')
  assert.equal(current.validation.ok, false, 'but it fails full validation')

  const result = await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: current.revision })
  assert.equal(result.ok, false)
  assert.equal(result.conflict, 'corrupt_current')
  assert.equal(readFileSync(path, 'utf8'), invalid, 'the invalid original is preserved byte-for-byte')
})

/* ---------------------------------------------------------------------------------------------- */
/* rework regression: #6 fixed-root path safety (missing dir create, symlinked parent)            */
/* ---------------------------------------------------------------------------------------------- */

test('saveWorkerRoutesAtomic creates a missing data directory and saves on the first attempt', async () => {
  const dir = join(ROOT, 'deep-missing', 'nested', `case-${caseNo++}`)
  const path = join(dir, 'worker-routes.json')
  assert.equal(existsSync(dir), false)
  const result = await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })
  assert.equal(result.ok, true)
  assert.equal(readFileSync(path, 'utf8'), WORKER_ROUTES_V1_EXAMPLE_JSON)
})

test('saveWorkerRoutesAtomic refuses to write when plugins-data is a symlink (fixed userData anchor)', async () => {
  const userData = freshDir()
  const other = join(ROOT, `other-${caseNo++}`)
  mkdirSync(other)
  symlinkSync(other, join(userData, 'plugins-data'))
  const path = join(userData, 'plugins-data', PLUGIN_KEY, WORKER_ROUTES_FILE_NAME)

  const result = await saveWorkerRoutesAtomic(
    { path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT },
    { dataDir: userData },
  )
  assert.equal(result.ok, false)
  assert.match(result.message ?? '', /符号链接/)
  assert.equal(existsSync(join(other, PLUGIN_KEY)), false, 'nothing is created inside the symlink target')
})

test('readWorkerRoutesFile refuses when plugins-data is a symlink (fixed userData anchor)', async () => {
  const userData = freshDir()
  const other = join(ROOT, `other-${caseNo++}`)
  mkdirSync(other)
  mkdirSync(join(other, PLUGIN_KEY))
  writeFileSync(join(other, PLUGIN_KEY, WORKER_ROUTES_FILE_NAME), WORKER_ROUTES_V1_EXAMPLE_JSON)
  symlinkSync(other, join(userData, 'plugins-data'))
  const path = join(userData, 'plugins-data', PLUGIN_KEY, WORKER_ROUTES_FILE_NAME)

  await assert.rejects(readWorkerRoutesFile(path, { dataDir: userData }), /符号链接/)
})

test('saveWorkerRoutesAtomic anchors on userData and writes the fixed suffix under dataDir', async () => {
  const userData = freshDir()
  const path = join(userData, 'plugins-data', PLUGIN_KEY, WORKER_ROUTES_FILE_NAME)
  const result = await saveWorkerRoutesAtomic(
    { path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT },
    { dataDir: userData },
  )
  assert.equal(result.ok, true)
  assert.equal(readFileSync(path, 'utf8'), WORKER_ROUTES_V1_EXAMPLE_JSON)
  const back = await readWorkerRoutesFile(path, { dataDir: userData })
  assert.equal(JSON.stringify(back.document), WORKER_ROUTES_V1_EXAMPLE_JSON)
})

test('saveWorkerRoutesAtomic rejects a path outside the fixed suffix under dataDir', async () => {
  const userData = freshDir()
  const wrong = join(userData, 'elsewhere', WORKER_ROUTES_FILE_NAME)
  const result = await saveWorkerRoutesAtomic(
    { path: wrong, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT },
    { dataDir: userData },
  )
  assert.equal(result.ok, false)
  assert.match(result.message ?? '', /固定数据后缀/)
  assert.equal(existsSync(wrong), false)
})

/* ---------------------------------------------------------------------------------------------- */
/* rework regression: #7 full write, size verification and precise cleanup                        */
/* ---------------------------------------------------------------------------------------------- */

test('a lock-fsync failure removes the half-initialized lock so the same process can save again', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  const first = await saveWorkerRoutesAtomic(
    { path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT },
    { faults: { failLockFsync: true } },
  )
  assert.equal(first.ok, false)
  assert.equal(existsSync(`${path}.lock`), false, 'no stale lock survives a failed lock init')

  const second = await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })
  assert.equal(second.ok, true, 'the same process is not blocked by a zombie lock')
})

test('a data-fsync failure leaves the original untouched and cleans temp and lock', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })
  const before = readFileSync(path, 'utf8')

  const result = await saveWorkerRoutesAtomic(
    { path, document: { schemaVersion: 1, profiles: { default: { agent: 'example-two' } } }, expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION },
    { faults: { failDataFsync: true } },
  )
  assert.equal(result.ok, false)
  assert.equal(readFileSync(path, 'utf8'), before, 'the original is preserved')
  assert.deepEqual(lockFiles(dir), [])
})

test('a truncated write is caught by the size guard and never replaces or creates the target', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  const result = await saveWorkerRoutesAtomic(
    { path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT },
    { faults: { truncateTempTo: 4 } },
  )
  assert.equal(result.ok, false)
  assert.equal(existsSync(path), false)
  assert.deepEqual(lockFiles(dir), [])
})

test('a pre-existing same-name temp file is not deleted when the exclusive temp create fails', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  const fixedToken = 'fixedtoken'
  const tempPath = `${path}.${process.pid}.${fixedToken}.tmp`
  writeFileSync(tempPath, 'keep-me')

  const result = await saveWorkerRoutesAtomic(
    { path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT },
    { token: () => fixedToken },
  )
  assert.equal(result.ok, false)
  assert.equal(readFileSync(tempPath, 'utf8'), 'keep-me', 'a file we never created is never removed')
  assert.equal(existsSync(`${path}.lock`), false)
})

/* ---------------------------------------------------------------------------------------------- */
/* rework regression v2: dead-guard safe auto-recovery and live-guard safety (#1 availability)     */
/* ---------------------------------------------------------------------------------------------- */

test('a stale guard from a dead same-host holder is safely recovered so a stale lock can be reclaimed', async () => {
  const dir = freshDir()
  const path = join(dir, WORKER_ROUTES_FILE_NAME)
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })

  const dead = await deadPid()
  const guardPath = `${path}.lock${WORKER_ROUTES_RECLAIM_LOCK_SUFFIX}`
  writeFileSync(`${path}.lock`, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-main', acquiredAt: 1 }))
  writeFileSync(guardPath, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-guard', acquiredAt: 1 }))

  const result = await saveWorkerRoutesAtomic({
    path,
    document: {
      schemaVersion: 1,
      profiles: { default: { agent: 'example' }, review: { agent: 'example', model: 'provider/group/model' } },
    },
    expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION,
  })
  assert.equal(result.ok, true, 'a dead guard is auto-recovered instead of deadlocking forever')
  assert.equal(existsSync(`${path}.lock`), false)
  assert.equal(existsSync(guardPath), false)
  assert.equal(existsSync(`${guardPath}.recover`), false, 'no recovery artifact is left behind')
  const after = await readWorkerRoutesFile(path)
  assert.equal(after.document?.profiles.review.model, 'provider/group/model')
})

test('a live guard is never deleted (no blind recovery), and the stale lock it protects is untouched', async () => {
  const dir = freshDir()
  const path = join(dir, WORKER_ROUTES_FILE_NAME)
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })
  const before = readFileSync(path, 'utf8')

  const dead = await deadPid()
  const guardPath = `${path}.lock${WORKER_ROUTES_RECLAIM_LOCK_SUFFIX}`
  writeFileSync(`${path}.lock`, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-main', acquiredAt: 1 }))
  writeFileSync(guardPath, JSON.stringify({ pid: process.pid, host: hostname(), token: 'live-guard', acquiredAt: Date.now() }))

  const result = await saveWorkerRoutesAtomic(
    {
      path,
      document: { schemaVersion: 1, profiles: { default: { agent: 'example-two' } } },
      expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION,
    },
    { lockWaitMs: 150, lockRetryMs: 20 },
  )
  assert.equal(result.ok, false)
  assert.equal(existsSync(guardPath), true, 'a live guard is respected, not deleted')
  assert.equal(existsSync(`${path}.lock`), true, 'the stale main lock is left alone while the guard is alive')
  assert.equal(readFileSync(path, 'utf8'), before)
})

/* ---------------------------------------------------------------------------------------------- */
/* rework regression v2: shared profile-name validator + C1 control rejection (#10)               */
/* ---------------------------------------------------------------------------------------------- */

test('profile names reuse the shared validator: internal space and C1 control are rejected like MCP', () => {
  const internalSpace = validateWorkerRoutes({
    schemaVersion: 1,
    profiles: { default: { agent: 'example' }, 'a b': { agent: 'example' } },
  })
  assert.ok(
    internalSpace.issues.some((issue) => issue.path === 'profiles.a b' && issue.code === 'option_disguise'),
    'internal space in a key is rejected',
  )

  const c1Name = `a\u0080b`
  const c1 = validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: 'example' }, [c1Name]: { agent: 'example' } } })
  assert.ok(c1.issues.some((issue) => issue.code === 'control_char'), 'C1 control in a key is rejected')
})

test('agent and model reject C1 control characters', () => {
  const c1 = '\u0085'
  assert.ok(
    validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: `exa${c1}mple` } } }).issues.some(
      (issue) => issue.code === 'control_char',
    ),
    'agent C1',
  )
  assert.ok(
    validateWorkerRoutes({ schemaVersion: 1, profiles: { default: { agent: 'example', model: `provider/${c1}model` } } }).issues.some(
      (issue) => issue.code === 'control_char',
    ),
    'model C1',
  )
})

/* ---------------------------------------------------------------------------------------------- */
/* micro-fix P1: a crashed `.recover` mutex must never become a permanent mutual exclusion         */
/* ---------------------------------------------------------------------------------------------- */

test('a stale recover mutex from a dead same-host holder is reclaimed so a repeated crash never deadlocks the save', async () => {
  const dir = freshDir()
  const path = join(dir, WORKER_ROUTES_FILE_NAME)
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })

  const dead = await deadPid()
  const guardPath = `${path}.lock${WORKER_ROUTES_RECLAIM_LOCK_SUFFIX}`
  const recoverPath = `${guardPath}.recover`
  writeFileSync(`${path}.lock`, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-main', acquiredAt: 1 }))
  writeFileSync(guardPath, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-guard', acquiredAt: 1 }))
  writeFileSync(recoverPath, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-recover', acquiredAt: 1 }))

  const result = await saveWorkerRoutesAtomic({
    path,
    document: {
      schemaVersion: 1,
      profiles: { default: { agent: 'example' }, review: { agent: 'example', model: 'provider/group/model' } },
    },
    expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION,
  })
  assert.equal(result.ok, true, 'a stale recover mutex must be auto-reclaimed, never a permanent busy lock')
  assert.equal(existsSync(`${path}.lock`), false)
  assert.equal(existsSync(guardPath), false)
  assert.equal(existsSync(recoverPath), false, 'no recover artifact survives the recovery')
  const after = await readWorkerRoutesFile(path)
  assert.equal(after.document?.profiles.review.model, 'provider/group/model')
})

test('a live recover mutex is never deleted and the stale lock it guards is left untouched', async () => {
  const dir = freshDir()
  const path = join(dir, WORKER_ROUTES_FILE_NAME)
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })
  const before = readFileSync(path, 'utf8')

  const dead = await deadPid()
  const guardPath = `${path}.lock${WORKER_ROUTES_RECLAIM_LOCK_SUFFIX}`
  const recoverPath = `${guardPath}.recover`
  const liveRecover = JSON.stringify({ pid: process.pid, host: hostname(), token: 'live-recover', acquiredAt: Date.now() })
  writeFileSync(`${path}.lock`, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-main', acquiredAt: 1 }))
  writeFileSync(guardPath, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-guard', acquiredAt: 1 }))
  writeFileSync(recoverPath, liveRecover)

  const result = await saveWorkerRoutesAtomic(
    { path, document: { schemaVersion: 1, profiles: { default: { agent: 'example-two' } } }, expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION },
    { lockWaitMs: 150, lockRetryMs: 20 },
  )
  assert.equal(result.ok, false, 'a live recover holder must block the save, not be raced')
  assert.equal(existsSync(recoverPath), true, 'a live recover mutex is respected, never deleted')
  assert.equal(readFileSync(recoverPath, 'utf8'), liveRecover, 'its bytes are unchanged')
  assert.equal(existsSync(`${path}.lock`), true, 'the stale main lock is left alone while a live recoverer holds the mutex')
  assert.equal(readFileSync(path, 'utf8'), before)
})

test('three processes recovering a dead recover mutex: exactly one wins, no double writer', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })

  const dead = await deadPid()
  const guardPath = `${path}.lock${WORKER_ROUTES_RECLAIM_LOCK_SUFFIX}`
  writeFileSync(`${path}.lock`, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-main', acquiredAt: 1 }))
  writeFileSync(guardPath, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-guard', acquiredAt: 1 }))
  writeFileSync(`${guardPath}.recover`, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-recover', acquiredAt: 1 }))

  const helper = writeSaveHelper(dir)
  const barrier = String(Date.now() + 400)
  const nextDocument = {
    schemaVersion: 1 as const,
    profiles: { default: { agent: 'example' }, review: { agent: 'example', model: 'provider/group/model' } },
  }
  const documentJson = JSON.stringify(nextDocument)
  const runner = (): Promise<string> =>
    runChild([helper, MODULE_SRC, path, WORKER_ROUTES_V1_EXAMPLE_REVISION, barrier, documentJson])

  const results = (await Promise.all([runner(), runner(), runner()])).map((text) => JSON.parse(text) as Record<string, unknown>)
  const wins = results.filter((result) => result.ok === true)
  const conflicts = results.filter((result) => result.ok === false && result.conflict === 'revision_mismatch')
  assert.equal(wins.length, 1, `exactly one writer wins: ${JSON.stringify(results)}`)
  assert.equal(conflicts.length, 2, `the other two get revision_mismatch: ${JSON.stringify(results)}`)
  assert.equal(readFileSync(path, 'utf8'), JSON.stringify(nextDocument), 'the file holds exactly the single winner\'s document')
  assert.deepEqual(lockFiles(dir), [], 'no lock, guard, recover or temp file survives the contention')
})

/* ---------------------------------------------------------------------------------------------- */
/* micro-fix P2: bounded rename retry on transient EPERM/EBUSY/EACCES, original bytes preserved     */
/* ---------------------------------------------------------------------------------------------- */

test('a transient rename failure (EPERM) is retried and the save still succeeds', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })

  const result = await saveWorkerRoutesAtomic(
    {
      path,
      document: {
        schemaVersion: 1,
        profiles: { default: { agent: 'example' }, review: { agent: 'example', model: 'provider/group/model' } },
      },
      expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION,
    },
    { faults: { renameFailCodes: ['EPERM'] } },
  )
  assert.equal(result.ok, true, 'one transient rename failure must not fail the save')
  const after = await readWorkerRoutesFile(path)
  assert.equal(after.document?.profiles.review.model, 'provider/group/model')
  assert.deepEqual(lockFiles(dir), [], 'no temp or lock survives a retried-then-succeeded rename')
})

test('an exhausted rename retry leaves the original bytes untouched and removes only its own temp file', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })
  const before = readFileSync(path)
  const beforeText = before.toString('utf8')

  const result = await saveWorkerRoutesAtomic(
    { path, document: { schemaVersion: 1, profiles: { default: { agent: 'example-two' } } }, expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION },
    { faults: { renameFailCodes: ['EPERM', 'EBUSY', 'EACCES', 'EPERM', 'EBUSY'] } },
  )
  assert.equal(result.ok, false, 'a persistent rename failure must be reported, never silently succeed')
  assert.equal(result.message, `写入失败：模拟 rename 失败`, 'the surfaced message is the bounded rename refusal')
  assert.equal(readFileSync(path, 'utf8'), beforeText, 'the original document bytes are unchanged')
  assert.deepEqual(lockFiles(dir), [], 'the temp file is cleaned and the lock released')
})

test('a non-transient rename error (EIO) is not retried and preserves the original', async () => {
  const dir = freshDir()
  const path = join(dir, 'worker-routes.json')
  await saveWorkerRoutesAtomic({ path, document: WORKER_ROUTES_V1_EXAMPLE, expectedRevision: WORKER_ROUTES_REVISION_ABSENT })
  const before = readFileSync(path, 'utf8')

  const result = await saveWorkerRoutesAtomic(
    { path, document: { schemaVersion: 1, profiles: { default: { agent: 'example-two' } } }, expectedRevision: WORKER_ROUTES_V1_EXAMPLE_REVISION },
    { faults: { renameFailCodes: ['EIO'] } },
  )
  assert.equal(result.ok, false)
  assert.equal(readFileSync(path, 'utf8'), before, 'only EPERM/EBUSY/EACCES are retried; EIO fails immediately')
  assert.deepEqual(lockFiles(dir), [])
})


test('validateWorkerRoutes rejects OpenCode #variant combined with effort', () => {
  const invalid = {
    schemaVersion: 1,
    profiles: { default: { agent: 'opencode', model: 'provider/model#fast', effort: 'high' } },
  }
  const result = validateWorkerRoutes(invalid)
  assert.equal(result.ok, false)
  const issue = result.issues.find((entry) => entry.code === 'variant_effort_conflict')
  assert.ok(issue)
  assert.match(issue.message, /#variant/)
  // Without the variant, or without effort, the same OpenCode model is valid.
  assert.equal(
    validateWorkerRoutes({
      schemaVersion: 1,
      profiles: { default: { agent: 'opencode', model: 'provider/model', effort: 'high' } },
    }).ok,
    true,
  )
  assert.equal(
    validateWorkerRoutes({
      schemaVersion: 1,
      profiles: { default: { agent: 'opencode', model: 'provider/model#fast' } },
    }).ok,
    true,
  )
})

test('custom model syntax allows legal selectors/variants but rejects overlong and shell-injection forms', () => {
  const allowedModels = [
    '@worker',
    'provider/model:level',
    'provider/id',
    'custom-grok-model',
    'provider/model#fast',
  ]
  for (const model of allowedModels) {
    const result = validateWorkerRoutes({
      schemaVersion: 1,
      profiles: { default: { agent: 'opencode', model } },
    })
    assert.equal(result.ok, true, `legal model must stay valid: ${model}`)
  }
  const rejectedModels = [
    'x'.repeat(WORKER_ROUTE_MODEL_MAX_LENGTH + 1),
    '$(id)',
    '`id`',
    'provider/model;rm',
    'provider/model|cat',
    'provider/model&&id',
    'provider/model>out',
    'provider/model\nnext',
    'provider/model id',
    '-model',
    'p//',
    '/a',
    'a/',
    'a//b',
    '@',
    '@/',
    '#',
    'a#',
    '#b',
    'a##',
    'a##b',
    'a#b#c',
    'a:',
    ':b',
    'a::b',
  ]
  for (const model of rejectedModels) {
    const result = validateWorkerRoutes({
      schemaVersion: 1,
      profiles: { default: { agent: 'pi', model } },
    })
    assert.equal(result.ok, false, `illegal model must be rejected: ${JSON.stringify(model.slice(0, 40))}`)
    assert.ok(result.issues.some((issue) => issue.path === 'profiles.default.model'))
  }
  assert.equal(WORKER_ROUTE_MODEL_MAX_LENGTH, 256)
})

test('mixed-case OpenCode agent IDs cannot bypass the #variant + effort conflict check', () => {
  // Even if a caller reaches the shared helper directly, conflict detection is case-insensitive.
  assert.equal(
    isWorkerRouteVariantEffortConflict({ agent: 'OpenCode', model: 'provider/model#fast', effort: 'high' }),
    true,
  )
  const result = validateWorkerRoutes({
    schemaVersion: 1,
    profiles: { default: { agent: 'OpenCode', model: 'provider/model#fast', effort: 'high' } },
  })
  assert.equal(result.ok, false)
  assert.ok(result.issues.some((issue) => issue.path === 'profiles.default.agent' && issue.code === 'wrong_type'))
})
