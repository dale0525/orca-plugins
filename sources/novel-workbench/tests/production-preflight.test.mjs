/**
 * The workbench core must prepare a Ref2VA job without Python.
 *
 * A checkout that ships the optional H3 adapter gets the authoritative dry-run;
 * one that does not still records the job, with the skipped preflight made
 * explicit instead of failing the request.
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { JOBS_PATH, mountCoreRoutes } from './support/core-routes.mjs'

function capture() {
  const chunks = []
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) { this.statusCode = status; this.headers = headers },
    write(chunk) { chunks.push(Buffer.from(chunk)) },
    end(chunk) {
      if (chunk) chunks.push(Buffer.from(chunk))
      this.body = Buffer.concat(chunks).toString('utf8')
    },
  }
}

function requestJson(method, url, value) {
  const payload = Buffer.from(JSON.stringify(value))
  return {
    method,
    url,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { yield payload },
  }
}

test('a Ref2VA job is prepared with an explicit skipped preflight when no adapter exists', async () => {
  const root = mkdtempSync(join(tmpdir(), 'novel-no-python-'))
  try {
    mkdirSync(join(root, 'works', 'demo', '03_production', 'ep01'), { recursive: true })
    const routes = mountCoreRoutes({ resolveWorkspaceRoot: () => root })
    const res = capture()
    await routes.get(JOBS_PATH)(
      requestJson('POST', `${JOBS_PATH}?path=works/demo/03_production/ep01/jobs.jsonl`, {
        job_id: 'job-001',
        shot_id: 'shot-001',
        ref2va: { shot_id: 'shot-001', prompt: '雨夜对峙，人物推门而入' },
      }),
      res,
    )
    assert.equal(res.statusCode, 201, res.body)
    const payload = JSON.parse(res.body)
    assert.equal(payload.job.shot_id, 'shot-001')
    assert.equal(payload.job.h3_preflight.adapter, 'unavailable')
    assert.equal(payload.job.h3_preflight.production_ready, false)
    assert.ok(payload.job.h3_preflight.warnings.some((warning) => warning.includes('skipped')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
