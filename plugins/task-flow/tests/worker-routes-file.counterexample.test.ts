// TEST-ONLY counterexamples for worker-routes-file (#51 round 3). They drive the REAL, unmodified
// file layer across real, independent Node processes, pausing only at the fs calls named in the audit
// report (guard rename / guard restore rename / main-lock unlink / final doc rename) so the exact
// interleaving can be reproduced deterministically. No write result is faked: barriers merely block a
// process until the harness resumes it; the deletion-failure case makes the real unlinkSync throw.
//
// These are red on the current frozen tree — they encode the SAFE behaviour that must hold:
//   * a live guard is never moved during dead-guard recovery;
//   * at most one writer wins the same revision;
//   * a non-successful writer never becomes the final document;
//   * repeated main-lock deletion failure must bound and refuse, not spin forever.
// Every save runs in a child with a hard kill so the suite itself can never hang.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, test } from 'node:test'
import { WORKER_ROUTES_V1_EXAMPLE_JSON, WORKER_ROUTES_V1_EXAMPLE_REVISION } from '../src/protocol.ts'

const MODULE_SRC = fileURLToPath(new URL('../src/worker-routes-file.ts', import.meta.url))
const PRELOAD = fileURLToPath(new URL('./worker-routes-file.barrier-preload.cjs', import.meta.url))
const CHILD = fileURLToPath(new URL('./worker-routes-file.counterexample-child.mjs', import.meta.url))

const tmpDirs: string[] = []
after(() => {
  for (const dir of tmpDirs) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
})

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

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
  throw new Error('could not obtain a dead pid')
}

type BarrierPoint = { op: 'rename' | 'unlink' | 'open'; name: string; endsWith?: string; srcEndsWith?: string; destEndsWith?: string; notContains?: string }

function spawnSave(
  dir: string,
  spec: { points?: BarrierPoint[]; expected: string; doc: unknown; unlinkFail?: { endsWith: string; notContains?: string } },
): { child: ReturnType<typeof spawn>; pid: number; done: Promise<{ code: number | null; signal: NodeJS.Signals | null; out: string; err: string }> } {
  const env: NodeJS.ProcessEnv = { ...process.env, WRF_DIR: dir, WRF_BARRIER: JSON.stringify(spec.points ?? []) }
  if (spec.unlinkFail) env.WRF_UNLINK_FAIL = JSON.stringify(spec.unlinkFail)
  const child = spawn(
    process.execPath,
    ['--require', PRELOAD, CHILD, MODULE_SRC, join(dir, 'worker-routes.json'), spec.expected, JSON.stringify(spec.doc)],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let out = ''
  let err = ''
  child.stdout?.on('data', (chunk) => {
    out += chunk
  })
  child.stderr?.on('data', (chunk) => {
    err += chunk
  })
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null; out: string; err: string }>((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal, out, err }))
  })
  return { child, pid: child.pid ?? 0, done }
}

async function waitFile(file: string, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(file)) return
    await sleep(10)
  }
  throw new Error(`timed out waiting for ${label}: ${file}`)
}

const reached = (dir: string, name: string, pid: number): string => join(dir, `reached-${name}.${pid}`)
const resume = (dir: string, name: string, pid: number): string => join(dir, `resume-${name}.${pid}`)
function parseResult(out: string): Record<string, unknown> {
  try {
    return JSON.parse(out) as Record<string, unknown>
  } catch {
    return { parseError: out }
  }
}

test('counterexample: multi-process recovery of a dead guard never moves a live guard and never double-wins the same revision', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tf51-r3-race-'))
  tmpDirs.push(dir)
  const docPath = join(dir, 'worker-routes.json')
  const lockPath = `${docPath}.lock`
  const guardPath = `${lockPath}.reclaim`
  const recoverPath = `${guardPath}.recover`

  const dead = await deadPid()
  writeFileSync(docPath, WORKER_ROUTES_V1_EXAMPLE_JSON)
  writeFileSync(lockPath, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-main', acquiredAt: 1 }))
  writeFileSync(guardPath, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-guard', acquiredAt: 1 }))
  const expected = WORKER_ROUTES_V1_EXAMPLE_REVISION

  const docA = { schemaVersion: 1, profiles: { default: { agent: 'example' }, a: { agent: 'example' } } }
  const docB = { schemaVersion: 1, profiles: { default: { agent: 'example' }, b: { agent: 'example' } } }
  const docC = { schemaVersion: 1, profiles: { default: { agent: 'example' }, c: { agent: 'example' } } }
  const docOf: Record<string, string> = { A: JSON.stringify(docA), B: JSON.stringify(docB), C: JSON.stringify(docC) }

  // B observes the dead guard, then pauses right BEFORE it would create the exclusive `.recover` mutex.
  // (In the fixed algorithm recovery is serialized by that exclusive-create mutex; the old racy
  // `rename(guard -> recover)` that could steal a live guard no longer exists.)
  const bPoints: BarrierPoint[] = [{ op: 'open', endsWith: '.reclaim.recover', name: 'b_recover' }]
  // A recovers the dead guard, holds a fresh LIVE guard, then pauses right BEFORE it unlinks the
  // confirmed-dead main lock (it still holds the guard at that instant).
  const aPoints: BarrierPoint[] = [{ op: 'unlink', endsWith: '.lock', notContains: '.reclaim', name: 'a_unlink' }]

  const B = spawnSave(dir, { points: bPoints, expected, doc: docB })
  let A: ReturnType<typeof spawnSave> | undefined
  let C: ReturnType<typeof spawnSave> | undefined
  try {
    await waitFile(reached(dir, 'b_recover', B.pid), 15000, 'B before recovery mutex')
    A = spawnSave(dir, { points: aPoints, expected, doc: docA })
    await waitFile(reached(dir, 'a_unlink', A.pid), 15000, 'A before main unlink')

    // A now holds a LIVE guard and is paused before the main-lock unlink; a second contender runs.
    C = spawnSave(dir, { points: [], expected, doc: docC })

    // Resume B: it tries the recovery mutex, re-reads the guard, and must see A's LIVE guard and refuse
    // to remove it. A is paused, so the guard is stable while we inspect it.
    writeFileSync(resume(dir, 'b_recover', B.pid), '1')
    await sleep(250)

    let liveGuardPid: number | null = null
    if (existsSync(guardPath)) {
      const record = JSON.parse(readFileSync(guardPath, 'utf8')) as { pid?: number }
      liveGuardPid = typeof record.pid === 'number' ? record.pid : null
    }
    // A's live guard must still be in place (never renamed away or deleted), and no recovery artifact left.
    const guardIntact = liveGuardPid === A.pid
    const recoverCleared = !existsSync(recoverPath)

    writeFileSync(resume(dir, 'a_unlink', A.pid), '1')
    const aDone = await A.done
    const bDone = await B.done
    const cDone = await C.done

    const results = { A: parseResult(aDone.out), B: parseResult(bDone.out), C: parseResult(cDone.out) }
    const winners = Object.entries(results)
      .filter(([, value]) => value && value.ok === true)
      .map(([key]) => key)
    const finalDoc = existsSync(docPath) ? readFileSync(docPath, 'utf8') : null

    const violations: string[] = []
    if (!guardIntact) violations.push('live_guard_moved_or_removed')
    if (!recoverCleared) violations.push('recover_mutex_left_behind')
    if (winners.length > 1) violations.push(`double_win:${winners.join('+')}`)
    if (winners.length === 0) violations.push('no_winner')
    if (winners.length === 1 && finalDoc !== docOf[winners[0]!]) {
      violations.push('final_doc_is_not_the_unique_winner')
    }
    for (const [key, value] of Object.entries(results)) {
      if (value && value.ok === true && !winners.includes(key)) violations.push(`unexpected_winner:${key}`)
    }

    assert.deepEqual(
      violations,
      [],
      `unsafe interleaving observed (want none): ${JSON.stringify({ violations, liveGuardPid, aPid: A.pid, recoverCleared, winners, results, finalDoc })}`,
    )
  } finally {
    for (const proc of [A, B, C]) {
      if (proc) {
        try {
          proc.child.kill('SIGKILL')
        } catch {
          // ignore
        }
      }
    }
  }
})

test('counterexample: repeated main-lock deletion failure must refuse within a bound, never spin forever', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tf51-r3-del-'))
  tmpDirs.push(dir)
  const docPath = join(dir, 'worker-routes.json')
  const lockPath = `${docPath}.lock`
  const dead = await deadPid()
  writeFileSync(docPath, WORKER_ROUTES_V1_EXAMPLE_JSON)
  writeFileSync(lockPath, JSON.stringify({ pid: dead, host: hostname(), token: 'dead-main', acquiredAt: 1 }))
  const expected = WORKER_ROUTES_V1_EXAMPLE_REVISION
  const doc = { schemaVersion: 1, profiles: { default: { agent: 'example' } } }

  // Every real unlinkSync of the main lock fails (EPERM). The frozen tree swallows it and, in the
  // guard-held branch, continues without ever checking the deadline -> an unbounded synchronous spin.
  const child = spawnSave(dir, {
    points: [],
    expected,
    doc,
    unlinkFail: { endsWith: '.lock', notContains: '.reclaim' },
  })
  const budgetMs = 2500
  const outcome = await Promise.race([
    child.done.then((result) => ({ finished: true as const, result })),
    sleep(budgetMs).then(() => {
      try {
        child.child.kill('SIGKILL')
      } catch {
        // ignore
      }
      return { finished: false as const }
    }),
  ])

  try {
    assert.equal(
      outcome.finished,
      true,
      `the save must terminate within ${budgetMs}ms even when the main lock cannot be deleted (frozen tree spins forever)`,
    )
    if (outcome.finished) {
      const result = parseResult(outcome.result.out)
      assert.equal(result.ok, false, `a bounded refusal is required; got ${JSON.stringify(result)}`)
    }
  } finally {
    try {
      child.child.kill('SIGKILL')
    } catch {
      // ignore
    }
  }
})
