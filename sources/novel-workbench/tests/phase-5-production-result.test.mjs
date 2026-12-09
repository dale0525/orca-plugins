import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { ingestProductionResult, ProductionResultError } from '../../../plugins/novel-workbench/runtime/core/src/production-result.mjs'

test('production result ingestion validates a completed file and returns lightweight metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-result-'))
  try {
    const jobsPath = join(root, 'works', 'demo', '03_production', 'ep01', 'jobs.jsonl')
    const outputPath = join(root, 'works', 'demo', '03_production', 'ep01', 'shots', 'shot-001', 'video.mp4')
    await mkdir(join(root, 'works', 'demo', '03_production', 'ep01', 'shots', 'shot-001'), { recursive: true })
    const bytes = Buffer.from('not-a-real-video-but-a-nonempty-provider-result')
    await writeFile(outputPath, bytes)
    const { createProductionJobLedger } = await import('../../../plugins/novel-workbench/runtime/core/src/production-ledger.mjs')
    const ledger = createProductionJobLedger(jobsPath)
    await ledger.upsert({ job_id: 'job-001', shot_id: 'shot-001', input_hash: 'a'.repeat(64) })
    await ledger.transition('job-001', 'running', { remote_task_id: 'remote-001' })
    const result = await ingestProductionResult({
      workspaceRoot: root,
      jobsPath,
      job: { job_id: 'job-001', shot_id: 'shot-001' },
      status: 'completed',
      output_path: 'shots/shot-001/video.mp4',
      duration_sec: 4,
      remote_task_id: 'remote-001',
      output_hash: createHash('sha256').update(bytes).digest('hex'),
    })
    assert.equal(result.status, 'completed')
    assert.equal(result.output_path, 'shots/shot-001/video.mp4')
    assert.equal(result.output_bytes, bytes.length)
    assert.match(result.output_hash, /^[0-9a-f]{64}$/)
    assert.equal(result.remote_task_id, 'remote-001')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('production result completes through the legacy call without workspaceRoot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-result-legacy-'))
  try {
    const jobsPath = join(root, 'works', 'demo', '03_production', 'ep01', 'jobs.jsonl')
    const outputDir = join(root, 'works', 'demo', '03_production', 'ep01', 'shots', 'shot-001')
    await mkdir(outputDir, { recursive: true })
    const bytes = Buffer.from('legacy provider result')
    await writeFile(join(outputDir, 'video.mp4'), bytes)
    const { createProductionJobLedger } = await import('../../../plugins/novel-workbench/runtime/core/src/production-ledger.mjs')
    const ledger = createProductionJobLedger(jobsPath)
    await ledger.upsert({ job_id: 'job-legacy', shot_id: 'shot-001', input_hash: 'l'.repeat(64) })
    await ledger.transition('job-legacy', 'running')
    const result = await ingestProductionResult({
      jobsPath,
      job: { job_id: 'job-legacy', shot_id: 'shot-001' },
      status: 'completed',
      output_path: 'shots/shot-001/video.mp4',
      output_hash: createHash('sha256').update(bytes).digest('hex'),
    })
    assert.equal(result.status, 'completed')
    assert.equal(result.output_path, 'shots/shot-001/video.mp4')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('production result ingestion fails closed for missing, escaped, or mismatched outputs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-result-invalid-'))
  try {
    const jobsPath = join(root, 'works', 'demo', '03_production', 'ep01', 'jobs.jsonl')
    await assert.rejects(
      () => ingestProductionResult({ workspaceRoot: root, jobsPath, job: { job_id: 'job-001', shot_id: 'shot-001' }, status: 'completed', output_path: 'shots/missing/video.mp4' }),
      (error) => error instanceof ProductionResultError && ['missing_output', 'invalid_output_path'].includes(error.code),
    )
    await assert.rejects(
      () => ingestProductionResult({ workspaceRoot: root, jobsPath, job: { job_id: 'job-001', shot_id: 'shot-001' }, status: 'completed', output_path: '../../package.json' }),
      (error) => error instanceof ProductionResultError && error.code === 'invalid_output_path',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('production result rejects an episode production root symlink outside the workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-result-episode-link-'))
  const outside = await mkdtemp(join(tmpdir(), 'novel-result-episode-outside-'))
  try {
    const worksRoot = join(root, 'works', 'demo', '03_production')
    const episodeLink = join(worksRoot, 'ep01')
    const outsideEpisode = join(outside, 'ep01')
    await mkdir(worksRoot, { recursive: true })
    await mkdir(join(outsideEpisode, 'shots', 'shot-001'), { recursive: true })
    await writeFile(join(outsideEpisode, 'shots', 'shot-001', 'video.mp4'), Buffer.from('outside episode output'))
    await symlink(outsideEpisode, episodeLink)
    const jobsPath = join(episodeLink, 'jobs.jsonl')
    const { createProductionJobLedger } = await import('../../../plugins/novel-workbench/runtime/core/src/production-ledger.mjs')
    const ledger = createProductionJobLedger(jobsPath)
    await ledger.upsert({ job_id: 'job-episode-link', shot_id: 'shot-001', input_hash: 'r'.repeat(64) })
    await ledger.transition('job-episode-link', 'running')
    await assert.rejects(
      () => ingestProductionResult({ workspaceRoot: root, jobsPath, job: { job_id: 'job-episode-link', shot_id: 'shot-001' }, status: 'completed', output_path: 'shots/shot-001/video.mp4' }),
      (error) => error instanceof ProductionResultError && error.code === 'invalid_output_path',
    )
    assert.equal((await ledger.get('job-episode-link')).status, 'running')
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('production result rejects an output symlink that escapes the workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-result-symlink-'))
  const outside = await mkdtemp(join(tmpdir(), 'novel-result-outside-'))
  try {
    const jobsPath = join(root, 'works', 'demo', '03_production', 'ep01', 'jobs.jsonl')
    const shotDir = join(root, 'works', 'demo', '03_production', 'ep01', 'shots', 'shot-001')
    await mkdir(shotDir, { recursive: true })
    const outsidePath = join(outside, 'video.mp4')
    await writeFile(outsidePath, Buffer.from('outside provider output'))
    await symlink(outsidePath, join(shotDir, 'video.mp4'))
    const { createProductionJobLedger } = await import('../../../plugins/novel-workbench/runtime/core/src/production-ledger.mjs')
    const ledger = createProductionJobLedger(jobsPath)
    await ledger.upsert({ job_id: 'job-symlink', shot_id: 'shot-001', input_hash: 's'.repeat(64) })
    await ledger.transition('job-symlink', 'running')
    await assert.rejects(
      () => ingestProductionResult({ workspaceRoot: root, jobsPath, job: { job_id: 'job-symlink', shot_id: 'shot-001' }, status: 'completed', output_path: 'shots/shot-001/video.mp4' }),
      (error) => error instanceof ProductionResultError && error.code === 'invalid_output_path',
    )
    const crossShotDir = join(root, 'works', 'demo', '03_production', 'ep01', 'shots', 'shot-002')
    await mkdir(crossShotDir, { recursive: true })
    await writeFile(join(crossShotDir, 'video.mp4'), Buffer.from('different shot output'))
    await symlink('../shot-002/video.mp4', join(shotDir, 'cross-shot.mp4'))
    await assert.rejects(
      () => ingestProductionResult({ workspaceRoot: root, jobsPath, job: { job_id: 'job-symlink', shot_id: 'shot-001' }, status: 'completed', output_path: 'shots/shot-001/cross-shot.mp4' }),
      (error) => error instanceof ProductionResultError && error.code === 'invalid_output_path',
    )
    assert.equal((await ledger.get('job-symlink')).status, 'running')
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('production result rejects a target shot directory symlink outside the workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-result-shot-link-'))
  const outside = await mkdtemp(join(tmpdir(), 'novel-result-shot-outside-'))
  try {
    const jobsPath = join(root, 'works', 'demo', '03_production', 'ep01', 'jobs.jsonl')
    const shotsRoot = join(root, 'works', 'demo', '03_production', 'ep01', 'shots')
    await mkdir(shotsRoot, { recursive: true })
    const outsideShot = join(outside, 'shot-001')
    await mkdir(outsideShot, { recursive: true })
    await writeFile(join(outsideShot, 'video.mp4'), Buffer.from('outside shot directory output'))
    await symlink(outsideShot, join(shotsRoot, 'shot-001'))
    const { createProductionJobLedger } = await import('../../../plugins/novel-workbench/runtime/core/src/production-ledger.mjs')
    const ledger = createProductionJobLedger(jobsPath)
    await ledger.upsert({ job_id: 'job-shot-link', shot_id: 'shot-001', input_hash: 't'.repeat(64) })
    await ledger.transition('job-shot-link', 'running')
    await assert.rejects(
      () => ingestProductionResult({ workspaceRoot: root, jobsPath, job: { job_id: 'job-shot-link', shot_id: 'shot-001' }, status: 'completed', output_path: 'shots/shot-001/video.mp4' }),
      (error) => error instanceof ProductionResultError && error.code === 'invalid_output_path',
    )
    assert.equal((await ledger.get('job-shot-link')).status, 'running')
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('production result rejects an in-workspace target shot alias symlink', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-result-shot-alias-'))
  try {
    const jobsPath = join(root, 'works', 'demo', '03_production', 'ep01', 'jobs.jsonl')
    const shotsRoot = join(root, 'works', 'demo', '03_production', 'ep01', 'shots')
    const realShot = join(shotsRoot, 'shot-real')
    await mkdir(realShot, { recursive: true })
    await writeFile(join(realShot, 'video.mp4'), Buffer.from('aliased shot output'))
    await symlink('shot-real', join(shotsRoot, 'shot-001'))
    const { createProductionJobLedger } = await import('../../../plugins/novel-workbench/runtime/core/src/production-ledger.mjs')
    const ledger = createProductionJobLedger(jobsPath)
    await ledger.upsert({ job_id: 'job-shot-alias', shot_id: 'shot-001', input_hash: 'u'.repeat(64) })
    await ledger.transition('job-shot-alias', 'running')
    await assert.rejects(
      () => ingestProductionResult({ workspaceRoot: root, jobsPath, job: { job_id: 'job-shot-alias', shot_id: 'shot-001' }, status: 'completed', output_path: 'shots/shot-001/video.mp4' }),
      (error) => error instanceof ProductionResultError && error.code === 'invalid_output_path',
    )
    assert.equal((await ledger.get('job-shot-alias')).status, 'running')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('production result rejects a shots directory symlink outside the production root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-result-shots-link-'))
  try {
    const jobsPath = join(root, 'works', 'demo', '03_production', 'ep01', 'jobs.jsonl')
    const productionRoot = join(root, 'works', 'demo', '03_production', 'ep01')
    const unrelatedRoot = join(root, 'unrelated-output')
    await mkdir(productionRoot, { recursive: true })
    await mkdir(join(unrelatedRoot, 'shot-001'), { recursive: true })
    await writeFile(join(unrelatedRoot, 'shot-001', 'video.mp4'), Buffer.from('unrelated output'))
    await symlink(unrelatedRoot, join(productionRoot, 'shots'))
    const { createProductionJobLedger } = await import('../../../plugins/novel-workbench/runtime/core/src/production-ledger.mjs')
    const ledger = createProductionJobLedger(jobsPath)
    await ledger.upsert({ job_id: 'job-shots-link', shot_id: 'shot-001', input_hash: 'v'.repeat(64) })
    await ledger.transition('job-shots-link', 'running')
    await assert.rejects(
      () => ingestProductionResult({ workspaceRoot: root, jobsPath, job: { job_id: 'job-shots-link', shot_id: 'shot-001' }, status: 'completed', output_path: 'shots/shot-001/video.mp4' }),
      (error) => error instanceof ProductionResultError && error.code === 'invalid_output_path',
    )
    assert.equal((await ledger.get('job-shots-link')).status, 'running')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('failed provider result transitions the running ledger job to failed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-result-failed-ledger-'))
  try {
    const jobsPath = join(root, 'works', 'demo', '03_production', 'ep01', 'jobs.jsonl')
    const { createProductionJobLedger } = await import('../../../plugins/novel-workbench/runtime/core/src/production-ledger.mjs')
    const ledger = createProductionJobLedger(jobsPath)
    await ledger.upsert({ job_id: 'job-failed', shot_id: 'shot-001', input_hash: 'd'.repeat(64) })
    await ledger.transition('job-failed', 'running', { remote_task_id: 'remote-failed' })
    const result = await ingestProductionResult({ jobsPath, job: { job_id: 'job-failed', shot_id: 'shot-001' }, status: 'failed', remote_task_id: 'remote-failed', error: 'provider rejected request' })
    assert.equal(result.status, 'failed')
    assert.equal((await ledger.get('job-failed')).status, 'failed')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('completed provider result callback is idempotent for the same output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-result-idempotent-'))
  try {
    const jobsPath = join(root, 'works', 'demo', '03_production', 'ep01', 'jobs.jsonl')
    const outputDir = join(root, 'works', 'demo', '03_production', 'ep01', 'shots', 'shot-001')
    await mkdir(outputDir, { recursive: true })
    const bytes = Buffer.from('idempotent provider result')
    await writeFile(join(outputDir, 'video.mp4'), bytes)
    const { createProductionJobLedger } = await import('../../../plugins/novel-workbench/runtime/core/src/production-ledger.mjs')
    const ledger = createProductionJobLedger(jobsPath)
    await ledger.upsert({ job_id: 'job-idempotent', shot_id: 'shot-001', input_hash: 'b'.repeat(64) })
    await ledger.transition('job-idempotent', 'running')
    const input = { jobsPath, job: { job_id: 'job-idempotent', shot_id: 'shot-001' }, status: 'completed', output_path: 'shots/shot-001/video.mp4', output_hash: createHash('sha256').update(bytes).digest('hex') }
    const first = await ingestProductionResult(input)
    const second = await ingestProductionResult(input)
    assert.equal(first.status, 'completed')
    assert.deepEqual(second, first)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('concurrent completed provider callbacks converge on one ledger result', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-result-concurrent-'))
  try {
    const jobsPath = join(root, 'works', 'demo', '03_production', 'ep01', 'jobs.jsonl')
    const outputDir = join(root, 'works', 'demo', '03_production', 'ep01', 'shots', 'shot-001')
    await mkdir(outputDir, { recursive: true })
    const bytes = Buffer.from('concurrent provider result')
    await writeFile(join(outputDir, 'video.mp4'), bytes)
    const { createProductionJobLedger } = await import('../../../plugins/novel-workbench/runtime/core/src/production-ledger.mjs')
    const ledger = createProductionJobLedger(jobsPath)
    await ledger.upsert({ job_id: 'job-concurrent', shot_id: 'shot-001', input_hash: 'c'.repeat(64) })
    await ledger.transition('job-concurrent', 'running')
    const input = { jobsPath, job: { job_id: 'job-concurrent', shot_id: 'shot-001' }, status: 'completed', output_path: 'shots/shot-001/video.mp4', output_hash: createHash('sha256').update(bytes).digest('hex') }
    const results = await Promise.all([ingestProductionResult(input), ingestProductionResult(input)])
    assert.equal(results[0].status, 'completed')
    assert.deepEqual(results[1], results[0])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('production result rejects wrong shot identity and cross-shot output path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-result-identity-'))
  try {
    const jobsPath = join(root, 'works', 'demo', '03_production', 'ep01', 'jobs.jsonl')
    const shotDir = join(root, 'works', 'demo', '03_production', 'ep01', 'shots', 'shot-002')
    await mkdir(shotDir, { recursive: true })
    await writeFile(join(shotDir, 'video.mp4'), 'bytes')
    const { createProductionJobLedger } = await import('../../../plugins/novel-workbench/runtime/core/src/production-ledger.mjs')
    const ledger = createProductionJobLedger(jobsPath)
    await ledger.upsert({ job_id: 'job-identity', shot_id: 'shot-001', input_hash: 'e'.repeat(64) })
    await ledger.transition('job-identity', 'running')
    await assert.rejects(() => ingestProductionResult({ jobsPath, job: { job_id: 'job-identity', shot_id: 'wrong-shot' }, status: 'completed', output_path: 'shots/shot-002/video.mp4' }), (error) => error.code === 'invalid_output_path')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

