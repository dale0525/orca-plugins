import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { lstat, stat, realpath } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { createProductionJobLedger } from './production-ledger.mjs'

export class ProductionResultError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ProductionResultError'
    this.code = code
  }
}

function outputRelativePath(value) {
  if (typeof value !== 'string' || !value.trim()) throw new ProductionResultError('missing_output', 'completed result requires output_path')
  const normalized = value.replaceAll('\\', '/')
  if (normalized.startsWith('/') || normalized.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new ProductionResultError('invalid_output_path', 'output_path must stay within the production workspace')
  }
  if (!normalized.startsWith('shots/')) throw new ProductionResultError('invalid_output_path', 'output_path must be relative to the episode shots directory')
  return normalized
}

function inferWorkspaceRoot(productionRootResolved) {
  const segments = productionRootResolved.split(sep)
  const worksIndex = segments.lastIndexOf('works')
  if (worksIndex <= 0) return productionRootResolved
  const inferred = segments.slice(0, worksIndex).join(sep)
  return inferred || sep
}

export async function ingestProductionResult({ workspaceRoot, jobsPath, job, status, output_path, output_hash, duration_sec, remote_task_id, error }) {
  if (!job || typeof job !== 'object' || !job.job_id || !job.shot_id) throw new ProductionResultError('invalid_job', 'job_id and shot_id are required')
  if (status === 'failed') {
    const message = typeof error === 'string' && error.trim() ? error.trim() : 'provider task failed'
    const ledger = createProductionJobLedger(jobsPath)
    const record = await ledger.transition(job.job_id, 'failed', {
      shot_id: job.shot_id,
      remote_task_id: remote_task_id || null,
      error: message,
    })
    return { status: record.status, job_id: record.job_id, shot_id: record.shot_id, remote_task_id: record.remote_task_id, error: record.error }
  }
  if (status !== 'completed') throw new ProductionResultError('invalid_status', 'result status must be completed or failed')
  const relativePath = outputRelativePath(output_path)
  const expectedShotPrefix = 'shots/' + job.shot_id + '/'
  if (!relativePath.startsWith(expectedShotPrefix)) throw new ProductionResultError('invalid_output_path', 'output_path must stay within the target shot directory')
  const productionRoot = dirname(jobsPath)
  const productionRootResolved = resolve(productionRoot)
  const workspaceRootResolved = resolve(workspaceRoot || inferWorkspaceRoot(productionRootResolved))
  const relativeResolved = resolve(productionRootResolved, relativePath)
  const targetShotRoot = resolve(productionRootResolved, 'shots', job.shot_id)
  const rootPrefix = productionRootResolved.endsWith(sep) ? productionRootResolved : productionRootResolved + sep
  if (!relativeResolved.startsWith(rootPrefix)) {
    throw new ProductionResultError('invalid_output_path', 'output_path must stay within the production workspace')
  }
  const absolutePath = relativeResolved
  let actualPath
  try {
    const targetShotEntry = await lstat(targetShotRoot)
    if (!targetShotEntry.isDirectory()) {
      throw new ProductionResultError('invalid_output_path', 'output_path must stay within the target shot directory')
    }
    const workspaceRealPath = await realpath(workspaceRootResolved)
    const productionRootRealPath = await realpath(productionRootResolved)
    const targetShotRealPath = await realpath(targetShotRoot)
    const actualWorkspacePrefix = workspaceRealPath.endsWith(sep) ? workspaceRealPath : workspaceRealPath + sep
    const productionPrefix = productionRootRealPath.endsWith(sep) ? productionRootRealPath : productionRootRealPath + sep
    const shotPrefix = targetShotRealPath.endsWith(sep) ? targetShotRealPath : targetShotRealPath + sep
    if (productionRootRealPath !== workspaceRealPath && !productionRootRealPath.startsWith(actualWorkspacePrefix)) {
      throw new ProductionResultError('invalid_output_path', 'output_path must stay within the production workspace')
    }
    if (targetShotRealPath !== productionRootRealPath && !targetShotRealPath.startsWith(productionPrefix)) {
      throw new ProductionResultError('invalid_output_path', 'output_path must stay within the production workspace')
    }
    actualPath = await realpath(absolutePath)
    if (!actualPath.startsWith(productionPrefix) || !actualPath.startsWith(shotPrefix)) {
      throw new ProductionResultError('invalid_output_path', 'output_path must stay within the target shot directory')
    }
  } catch (error) {
    if (error instanceof ProductionResultError) throw error
    throw new ProductionResultError('missing_output', 'completed result file does not exist')
  }
  let file
  try {
    file = await stat(actualPath)
  } catch {
    throw new ProductionResultError('missing_output', 'completed result file does not exist')
  }
  if (!file.isFile() || file.size <= 0) throw new ProductionResultError('invalid_output', 'completed result file must be non-empty')
  const hash = createHash('sha256')
  await pipeline(createReadStream(actualPath), hash)
  const actualHash = hash.digest('hex')
  if (output_hash && actualHash !== String(output_hash).toLowerCase()) throw new ProductionResultError('output_hash_mismatch', 'completed result hash does not match output_hash')
  const ledger = createProductionJobLedger(jobsPath)
  const current = await ledger.get(job.job_id)
  if (current?.status === 'completed' && current.output_path === relativePath && current.output_hash && (!output_hash || current.output_hash === String(output_hash).toLowerCase())) {
    return {
      status: current.status,
      job_id: current.job_id,
      shot_id: current.shot_id,
      output_path: current.output_path,
      output_hash: current.output_hash,
      output_bytes: current.output_bytes,
      duration_sec: current.duration_sec,
      remote_task_id: current.remote_task_id,
    }
  }
  let record
  try {
    record = await ledger.transition(job.job_id, 'completed', {
      output_path: relativePath,
      shot_id: job.shot_id,
      output_hash: actualHash,
      output_bytes: file.size,
      duration_sec: Number.isFinite(duration_sec) ? duration_sec : null,
      remote_task_id: remote_task_id || null,
    })
  } catch (transitionError) {
    if (transitionError?.name === 'IllegalTransitionError') {
      const concurrent = await ledger.get(job.job_id)
      if (concurrent?.status === 'completed' && concurrent.output_path === relativePath && concurrent.output_hash === actualHash) {
        record = concurrent
      } else {
        throw transitionError
      }
    } else {
      throw transitionError
    }
  }
  return {
    status: record.status,
    job_id: record.job_id,
    shot_id: record.shot_id,
    output_path: record.output_path,
    output_hash: record.output_hash,
    output_bytes: record.output_bytes,
    duration_sec: record.duration_sec,
    remote_task_id: record.remote_task_id,
  }
}
