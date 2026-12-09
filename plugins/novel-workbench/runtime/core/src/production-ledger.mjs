import { readFile, writeFile, appendFile, rename, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

export const VALID_STATUSES = Object.freeze([
  'prepared',
  'running',
  'completed',
  'failed',
]);

export const ALLOWED_TRANSITIONS = Object.freeze({
  prepared: Object.freeze(['running', 'failed']),
  running: Object.freeze(['completed', 'failed']),
  completed: Object.freeze([]),
  failed: Object.freeze([]),
});

export class LedgerError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LedgerError';
  }
}

export class IllegalTransitionError extends LedgerError {
  constructor(message) {
    super(message);
    this.name = 'IllegalTransitionError';
  }
}

export class ValidationError extends LedgerError {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

function normalizeUpdatedAt(value) {
  if (value === undefined || value === null || value === '') return new Date().toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) throw new ValidationError('updated_at must be a valid date');
    return parsed.toISOString();
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new ValidationError('updated_at must be a valid date');
  return parsed.toISOString();
}

class AsyncLock {
  constructor() {
    this._queue = Promise.resolve();
  }

  async runExclusive(fn) {
    let release;
    const waitPromise = new Promise((res) => {
      release = res;
    });
    const currentQueue = this._queue;
    this._queue = currentQueue.catch(() => {}).then(() => waitPromise);
    await currentQueue.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

const fileLocks = new Map();

function getFileLock(resolvedPath) {
  let lock = fileLocks.get(resolvedPath);
  if (!lock) {
    lock = new AsyncLock();
    fileLocks.set(resolvedPath, lock);
  }
  return lock;
}

async function loadJobsMap(filePath) {
  const jobs = new Map();
  let content = '';
  try {
    content = await readFile(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      return jobs;
    }
    throw err;
  }

  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (parseErr) {
      console.warn(`[production-ledger] skipping corrupted JSON line ${filePath}:${i + 1}: ${parseErr.message}`);
      continue;
    }
    if (parsed && typeof parsed === 'object' && parsed.job_id) {
      jobs.set(parsed.job_id, parsed);
    }
  }
  return jobs;
}

async function appendJobLine(filePath, record) {
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true });

  let needsLeadingNewline = false;
  if (existsSync(filePath)) {
    try {
      const content = await readFile(filePath, 'utf8');
      if (content.length > 0 && !content.endsWith('\n')) {
        needsLeadingNewline = true;
      }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  const line = (needsLeadingNewline ? '\n' : '') + JSON.stringify(record) + '\n';
  await appendFile(filePath, line, { encoding: 'utf8', flush: true });
}

function extractRecord(input, existing = null) {
  if (!input || typeof input !== 'object') {
    throw new ValidationError('Job payload must be an object');
  }

  const job_id = input.job_id ?? input.jobId ?? existing?.job_id;
  const shot_id = input.shot_id ?? input.shotId ?? existing?.shot_id;
  const input_hash = input.input_hash ?? input.inputHash ?? existing?.input_hash;

  if (!job_id) throw new ValidationError('Missing required field: job_id');
  if (!shot_id) throw new ValidationError('Missing required field: shot_id');
  if (!input_hash) throw new ValidationError('Missing required field: input_hash');

  const status = input.status ?? existing?.status ?? 'prepared';
  if (!VALID_STATUSES.includes(status)) {
    throw new ValidationError(
      `Invalid status "${status}". Allowed statuses: ${VALID_STATUSES.join(', ')}`
    );
  }

  const output_path = input.output_path ?? input.outputPath ?? existing?.output_path ?? null;
  const remote_task_id = input.remote_task_id ?? input.remoteTaskId ?? existing?.remote_task_id ?? null;
  const updated_at = normalizeUpdatedAt(input.updated_at ?? input.updatedAt ?? existing?.updated_at);

  const base = existing ? { ...existing } : {};
  const record = {
    ...base,
    ...input,
    job_id,
    shot_id,
    input_hash,
    status,
    output_path,
    remote_task_id,
    updated_at,
  };

  delete record.jobId;
  delete record.shotId;
  delete record.inputHash;
  delete record.outputPath;
  delete record.remoteTaskId;
  delete record.updatedAt;

  return record;
}

export class ProductionJobLedger {
  constructor(filePathOrOptions) {
    let path;
    if (typeof filePathOrOptions === 'string') {
      path = filePathOrOptions;
    } else if (filePathOrOptions && typeof filePathOrOptions === 'object') {
      path = filePathOrOptions.filePath || filePathOrOptions.path;
    }

    if (!path) {
      throw new ValidationError('ProductionJobLedger requires a valid filePath');
    }

    this.filePath = resolve(path);
    this._lock = getFileLock(this.filePath);
  }

  async list(filter = null) {
    return this._lock.runExclusive(async () => {
      const jobs = await loadJobsMap(this.filePath);
      const list = Array.from(jobs.values());

      if (!filter) return list;

      if (typeof filter === 'function') {
        return list.filter(filter);
      }

      if (typeof filter === 'object') {
        const entries = Object.entries(filter);
        return list.filter((job) => entries.every(([k, v]) => job[k] === v));
      }

      return list;
    });
  }

  async findByInputHash(inputHash, options = null) {
    if (!inputHash) return null;

    return this._lock.runExclusive(async () => {
      const jobs = await loadJobsMap(this.filePath);
      const matching = [];
      for (const job of jobs.values()) {
        if (job.input_hash === inputHash) {
          matching.push(job);
        }
      }

      if (matching.length === 0) return null;

      let targetStatus = null;
      if (typeof options === 'string') {
        targetStatus = options;
      } else if (options && typeof options === 'object' && options.status) {
        targetStatus = options.status;
      }

      if (targetStatus) {
        const filtered = matching.filter((j) => j.status === targetStatus);
        if (filtered.length === 0) return null;
        filtered.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
        return filtered[0];
      }

      const statusPriority = {
        completed: 4,
        running: 3,
        prepared: 2,
        failed: 1,
      };

      matching.sort((a, b) => {
        const pDiff = (statusPriority[b.status] || 0) - (statusPriority[a.status] || 0);
        if (pDiff !== 0) return pDiff;
        return (b.updated_at || '').localeCompare(a.updated_at || '');
      });

      return matching[0];
    });
  }

  async findAllByInputHash(inputHash) {
    if (!inputHash) return [];
    return this._lock.runExclusive(async () => {
      const jobs = await loadJobsMap(this.filePath);
      const matching = [];
      for (const job of jobs.values()) {
        if (job.input_hash === inputHash) {
          matching.push(job);
        }
      }
      return matching;
    });
  }

  async get(jobId) {
    if (!jobId) return null;
    return this._lock.runExclusive(async () => {
      const jobs = await loadJobsMap(this.filePath);
      return jobs.get(jobId) || null;
    });
  }

  async findByJobId(jobId) {
    return this.get(jobId);
  }

  async upsert(jobPayload) {
    if (!jobPayload || typeof jobPayload !== 'object') {
      throw new ValidationError('Job payload must be an object');
    }

    return this._lock.runExclusive(async () => {
      const jobs = await loadJobsMap(this.filePath);
      const jobId = jobPayload.job_id ?? jobPayload.jobId;
      const existing = jobId ? jobs.get(jobId) : null;
      const targetStatus = jobPayload.status;
      const requestedShotId = jobPayload.shot_id ?? jobPayload.shotId;
      const requestedInputHash = jobPayload.input_hash ?? jobPayload.inputHash;

      if (!existing) {
        if (targetStatus && targetStatus !== 'prepared') {
          throw new ValidationError('New jobs must start in prepared status');
        }
      } else {
        if (requestedShotId && requestedShotId !== existing.shot_id) {
          throw new ValidationError(`Cannot change shot_id for existing job "${jobId}"`);
        }
        if (requestedInputHash && requestedInputHash !== existing.input_hash) {
          throw new ValidationError(`Cannot change input_hash for existing job "${jobId}"`);
        }
        if (existing.status === 'completed' || existing.status === 'failed') {
          if (!targetStatus || targetStatus === existing.status) return existing;
        }
        if (targetStatus && targetStatus !== existing.status) {
          const allowed = ALLOWED_TRANSITIONS[existing.status] || [];
          if (!allowed.includes(targetStatus)) {
            throw new IllegalTransitionError(
              `Illegal transition via upsert: cannot transition job "${jobId}" from "${existing.status}" to "${targetStatus}"`
            );
          }
        }
      }

      const record = extractRecord(jobPayload, existing);
      await appendJobLine(this.filePath, record);
      return record;
    });
  }

  async transition(jobIdOrOptions, nextStatusArg, patchArg = {}) {
    let jobId;
    let nextStatus;
    let patch = {};

    if (typeof jobIdOrOptions === 'object' && jobIdOrOptions !== null) {
      jobId = jobIdOrOptions.job_id ?? jobIdOrOptions.jobId;
      nextStatus = jobIdOrOptions.status ?? jobIdOrOptions.nextStatus;
      const { job_id, jobId: _, status, nextStatus: __, ...rest } = jobIdOrOptions;
      patch = rest;
    } else {
      jobId = jobIdOrOptions;
      nextStatus = nextStatusArg;
      patch = patchArg || {};
    }

    if (!jobId) {
      throw new ValidationError('Missing required parameter: jobId');
    }
    if (!nextStatus) {
      throw new ValidationError('Missing required parameter: nextStatus');
    }
    if (!VALID_STATUSES.includes(nextStatus)) {
      throw new ValidationError(
        `Invalid status "${nextStatus}". Allowed statuses: ${VALID_STATUSES.join(', ')}`
      );
    }

    return this._lock.runExclusive(async () => {
      const jobs = await loadJobsMap(this.filePath);
      const existing = jobs.get(jobId);
      if (!existing) {
        throw new LedgerError(`Job not found: "${jobId}"`);
      }

      const requestedShotId = patch.shot_id ?? patch.shotId;
      const requestedInputHash = patch.input_hash ?? patch.inputHash;
      if (requestedShotId && requestedShotId !== existing.shot_id) {
        throw new ValidationError(`Cannot change shot_id for existing job "${jobId}"`);
      }
      if (requestedInputHash && requestedInputHash !== existing.input_hash) {
        throw new ValidationError(`Cannot change input_hash for existing job "${jobId}"`);
      }

      const currentStatus = existing.status;
      const allowed = ALLOWED_TRANSITIONS[currentStatus] || [];
      if (!allowed.includes(nextStatus)) {
        throw new IllegalTransitionError(
          `Illegal transition: cannot transition job "${jobId}" from "${currentStatus}" to "${nextStatus}"`
        );
      }

      const updated = extractRecord(
        {
          ...patch,
          job_id: jobId,
          status: nextStatus,
          updated_at: patch.updated_at ?? patch.updatedAt ?? new Date().toISOString(),
        },
        existing
      );

      await appendJobLine(this.filePath, updated);
      return updated;
    });
  }

  async compact() {
    return this._lock.runExclusive(async () => {
      const jobs = await loadJobsMap(this.filePath);
      const dir = dirname(this.filePath);
      await mkdir(dir, { recursive: true });

      const tempPath = `${this.filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2)}`;
      let content = '';
      for (const job of jobs.values()) {
        content += JSON.stringify(job) + '\n';
      }

      await writeFile(tempPath, content, { encoding: 'utf8', flush: true });
      await rename(tempPath, this.filePath);
      return Array.from(jobs.values());
    });
  }
}

export function createProductionJobLedger(filePathOrOptions) {
  return new ProductionJobLedger(filePathOrOptions);
}

export default ProductionJobLedger;
