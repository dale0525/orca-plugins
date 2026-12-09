/**
 * `audit_event_prose` bundle: one deterministic, read-only call that composes
 * word count, the prose audit (with the naked-fact table), function-word density
 * and rhythm against the shipped style-sample baseline.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  assertMentorPathInside,
  auditEventProse,
} from '../../../plugins/novel-workbench/runtime/cli/lib/prose-audit-bundle.mjs'

const WORKSPACE_ROOT = resolve(import.meta.dirname, 'fixtures')
const PROJECT = 'works/demo-novel'
const EVENT_PATH = `${PROJECT}/01_novel/events/unit_v01_u01/001.md`
const STYLE_SAMPLES = resolve(import.meta.dirname, 'fixtures/synthetic-samples')

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

test('auditEventProse returns every instrument and never writes the work', async () => {
  const absolute = join(WORKSPACE_ROOT, EVENT_PATH)
  const before = sha256(absolute)
  const result = await auditEventProse({
    workspaceRoot: WORKSPACE_ROOT,
    path: EVENT_PATH,
    samplesDir: STYLE_SAMPLES,
    floor: 'p10',
    naked: true,
  })
  assert.equal(sha256(absolute), before, 'the audited file must be byte-identical')

  assert.equal(result.path, EVENT_PATH)
  assert.equal(result.projectPath, PROJECT)
  assert.ok(result.wordCount > 0)
  assert.ok(Array.isArray(result.proseAudit.nakedSentences))
  assert.equal(typeof result.proseAudit.nakedFactsCount, 'number')
  assert.ok(result.proseAudit.nakedTable === null || typeof result.proseAudit.nakedTable === 'string')
  assert.ok(result.functionWords && Array.isArray(result.functionWords.dimensions))
  assert.equal(result.functionWords.floor, 'p10')
  assert.ok(result.rhythm && typeof result.rhythm === 'object')
  assert.ok(result.summary && result.summary.gates)
  assert.equal(typeof result.summary.gates.functionWords, 'boolean')
  assert.equal(result.summary.wordCount, result.wordCount)
})

test('a missing samples directory degrades with a warning instead of throwing', async () => {
  const result = await auditEventProse({
    workspaceRoot: WORKSPACE_ROOT,
    path: EVENT_PATH,
    samplesDir: join(WORKSPACE_ROOT, 'no-such-samples'),
    floor: 'p10',
  })
  assert.ok(result.warnings.some((warning) => warning.includes('降级')))
  assert.equal(result.functionWords.pass, null)
})

test('empty corpusDir and samplesDir never whitelist process.cwd()', () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-audit-empty-roots-'))
  try {
    mkdirSync(join(root, 'works'), { recursive: true })
    for (const empty of ['', '   ']) {
      assert.throws(
        () => assertMentorPathInside({
          workspaceRoot: root,
          corpusDir: empty,
          samplesDir: empty,
          value: join(process.cwd(), 'package.json'),
        }),
        (error) => error.code === 'path_outside_works',
      )
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a path outside the workspace root is refused', async () => {
  await assert.rejects(
    () => auditEventProse({ workspaceRoot: WORKSPACE_ROOT, path: '/etc/passwd' }),
    (error) => error.code === 'path_outside_works',
  )
})

test('a symlink under works/ cannot point the audit at a file outside works/', async () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-audit-escape-'))
  try {
    mkdirSync(join(root, 'works', 'demo', '01_novel', 'events', 'unit_u01'), { recursive: true })
    const outside = join(root, 'outside.md')
    writeFileSync(outside, 'outside secret\n')
    const link = join(root, 'works', 'demo', '01_novel', 'events', 'unit_u01', '001.md')
    symlinkSync(outside, link)
    await assert.rejects(
      () => auditEventProse({ workspaceRoot: root, path: 'works/demo/01_novel/events/unit_u01/001.md' }),
      (error) => error.code === 'path_outside_works',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('project_path and mentor paths must stay inside their allowed roots', async () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-audit-boundary-'))
  try {
    mkdirSync(join(root, 'works', 'demo', '01_novel', 'events', 'unit_u01'), { recursive: true })
    const eventPath = join(root, 'works', 'demo', '01_novel', 'events', 'unit_u01', '001.md')
    writeFileSync(eventPath, '他推门进去，屋里没有人。\n')
    await assert.rejects(
      () => auditEventProse({
        workspaceRoot: root,
        path: 'works/demo/01_novel/events/unit_u01/001.md',
        projectPath: 'works/../demo',
      }),
      (error) => error.code === 'invalid_project_path' || error.code === 'path_outside_works',
    )
    await assert.rejects(
      () => auditEventProse({
        workspaceRoot: root,
        path: 'works/demo/01_novel/events/unit_u01/001.md',
        mentor: ['/etc/passwd'],
      }),
      (error) => error.code === 'path_outside_works',
    )
    const outsideMentor = join(root, 'outside-mentor.md')
    writeFileSync(outsideMentor, 'outside mentor\n')
    const mentorLink = join(root, 'works', 'demo', 'mentor.md')
    symlinkSync(outsideMentor, mentorLink)
    await assert.rejects(
      () => auditEventProse({
        workspaceRoot: root,
        path: 'works/demo/01_novel/events/unit_u01/001.md',
        mentor: [mentorLink],
      }),
      (error) => error.code === 'path_outside_works',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
