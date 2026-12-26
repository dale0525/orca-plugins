// TEST-ONLY fs instrumenter for the worker-routes-file counterexamples.
// It is installed with `node --require` so the real (unmodified) file layer's named `node:fs`
// bindings resolve to these wrappers. It does NOT fake any write result: barriers simply block the
// calling process (real synchronous wait) until the harness writes a resume file, and the fault
// injector makes the real `unlinkSync` throw for the matching path. No production code is touched.
'use strict'
const fs = require('node:fs')
const path = require('node:path')

const DIR = process.env.WRF_DIR || ''
const POINTS = process.env.WRF_BARRIER ? JSON.parse(process.env.WRF_BARRIER) : []
const UNLINK_FAIL = process.env.WRF_UNLINK_FAIL ? JSON.parse(process.env.WRF_UNLINK_FAIL) : null
const FAIL_STATE = UNLINK_FAIL ? { remaining: UNLINK_FAIL.remaining } : null

const waitBuf = new Int32Array(new SharedArrayBuffer(4))
function sleepSync(ms) {
  // Blocks the current (single) JS thread for at most `ms` without a notifier.
  Atomics.wait(waitBuf, 0, 0, ms)
}

const usedPoints = new Set()

function waitBarrier(name, timeoutMs) {
  if (!DIR) return
  const reached = path.join(DIR, `reached-${name}.${process.pid}`)
  const resume = path.join(DIR, `resume-${name}.${process.pid}`)
  try {
    fs.writeFileSync(reached, '1')
  } catch {
    /* ignore */
  }
  const deadline = Date.now() + (timeoutMs || 20000)
  while (Date.now() < deadline) {
    if (fs.existsSync(resume)) return
    sleepSync(10)
  }
}

function str(v) {
  return typeof v === 'string' ? v : ''
}

function matchPoint(op, args) {
  for (const p of POINTS) {
    if (p.op !== op) continue
    if (usedPoints.has(p.name)) continue
    const src = str(args[0])
    const dest = str(args[1])
    if (p.endsWith && !(src.endsWith(p.endsWith) || dest.endsWith(p.endsWith))) continue
    if (p.srcEndsWith && !src.endsWith(p.srcEndsWith)) continue
    if (p.destEndsWith && !dest.endsWith(p.destEndsWith)) continue
    if (p.notContains && (src.includes(p.notContains) || dest.includes(p.notContains))) continue
    return p
  }
  return null
}

const origRename = fs.renameSync
fs.renameSync = function (...args) {
  const point = matchPoint('rename', args)
  if (point) {
    usedPoints.add(point.name)
    waitBarrier(point.name, point.timeoutMs)
  }
  return origRename.apply(fs, args)
}

const origUnlink = fs.unlinkSync
fs.unlinkSync = function (...args) {
  const target = str(args[0])
  if (
    UNLINK_FAIL &&
    target.endsWith(UNLINK_FAIL.endsWith) &&
    !(UNLINK_FAIL.notContains && target.includes(UNLINK_FAIL.notContains)) &&
    (FAIL_STATE.remaining === undefined || FAIL_STATE.remaining > 0)
  ) {
    if (FAIL_STATE.remaining !== undefined) FAIL_STATE.remaining--
    const err = new Error('injected unlink failure')
    err.code = 'EPERM'
    throw err
  }
  const point = matchPoint('unlink', args)
  if (point) {
    usedPoints.add(point.name)
    waitBarrier(point.name, point.timeoutMs)
  }
  return origUnlink.apply(fs, args)
}

const origOpen = fs.openSync
fs.openSync = function (...args) {
  const point = matchPoint('open', args)
  if (point) {
    usedPoints.add(point.name)
    waitBarrier(point.name, point.timeoutMs)
  }
  return origOpen.apply(fs, args)
}
