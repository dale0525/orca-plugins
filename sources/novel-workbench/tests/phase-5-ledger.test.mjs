import assert from 'node:assert/strict';
import { test, describe, beforeEach, afterEach } from 'node:test';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ProductionJobLedger,
  VALID_STATUSES,
  ALLOWED_TRANSITIONS,
  IllegalTransitionError,
  createProductionJobLedger,
} from '../../../plugins/novel-workbench/runtime/core/src/production-ledger.mjs';

describe('Phase 5 Production Job Ledger', () => {
  let tempDir;
  let ledgerPath;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'dsh-ledger-test-'));
    ledgerPath = join(tempDir, '03_production', 'ep01', 'jobs.jsonl');
  });

  afterEach(() => {
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('initializes ledger and creates parent directories on demand', async () => {
    const ledger = new ProductionJobLedger(ledgerPath);
    assert.equal(ledger.filePath, ledgerPath);
    const jobs = await ledger.list();
    assert.deepEqual(jobs, []);
  });

  test('factory function createProductionJobLedger returns instance', async () => {
    const ledger = createProductionJobLedger({ filePath: ledgerPath });
    assert.ok(ledger instanceof ProductionJobLedger);
  });

  test('upsert creates new job with minimal fields and default values', async () => {
    const ledger = new ProductionJobLedger(ledgerPath);
    const created = await ledger.upsert({
      job_id: 'job-001',
      shot_id: 'shot-001',
      input_hash: 'hash-abc-123',
    });

    assert.equal(created.job_id, 'job-001');
    assert.equal(created.shot_id, 'shot-001');
    assert.equal(created.input_hash, 'hash-abc-123');
    assert.equal(created.status, 'prepared');
    assert.equal(created.output_path, null);
    assert.equal(created.remote_task_id, null);
    assert.ok(typeof created.updated_at === 'string');

    // Verify file content has 1 valid JSON line
    const raw = readFileSync(ledgerPath, 'utf8');
    const lines = raw.trim().split('\n');
    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0]);
    assert.equal(parsed.job_id, 'job-001');
    assert.equal(parsed.status, 'prepared');
  });

  test('upsert validates required fields (job_id, shot_id, input_hash)', async () => {
    const ledger = new ProductionJobLedger(ledgerPath);
    await assert.rejects(
      () => ledger.upsert({ shot_id: 's1', input_hash: 'h1' }),
      /job_id/
    );
    await assert.rejects(
      () => ledger.upsert({ job_id: 'j1', input_hash: 'h1' }),
      /shot_id/
    );
    await assert.rejects(
      () => ledger.upsert({ job_id: 'j1', shot_id: 's1' }),
      /input_hash/
    );
  });

  test('state transition prepared -> running -> completed', async () => {
    const ledger = new ProductionJobLedger(ledgerPath);
    await ledger.upsert({
      job_id: 'job-life',
      shot_id: 'shot-life',
      input_hash: 'hash-life',
    });

    const running = await ledger.transition('job-life', 'running', {
      remote_task_id: 'remote-job-999',
    });
    assert.equal(running.status, 'running');
    assert.equal(running.remote_task_id, 'remote-job-999');

    const completed = await ledger.transition('job-life', 'completed', {
      output_path: 'ep01/shots/shot-life/video.mp4',
    });
    assert.equal(completed.status, 'completed');
    assert.equal(completed.output_path, 'ep01/shots/shot-life/video.mp4');
    assert.equal(completed.remote_task_id, 'remote-job-999');

    // Deduplicated list returns single latest record
    const jobs = await ledger.list();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].status, 'completed');
    assert.equal(jobs[0].output_path, 'ep01/shots/shot-life/video.mp4');

    // But file contains 3 appended JSON lines
    const raw = readFileSync(ledgerPath, 'utf8');
    const lines = raw.trim().split('\n');
    assert.equal(lines.length, 3);
  });

  test('state transition running -> failed and prepared -> failed', async () => {
    const ledger = new ProductionJobLedger(ledgerPath);
    await ledger.upsert({ job_id: 'j-fail-1', shot_id: 's1', input_hash: 'h1' });
    await ledger.transition('j-fail-1', 'running');
    const failed1 = await ledger.transition('j-fail-1', 'failed', { error: 'API timeout' });
    assert.equal(failed1.status, 'failed');

    await ledger.upsert({ job_id: 'j-fail-2', shot_id: 's2', input_hash: 'h2' });
    const failed2 = await ledger.transition('j-fail-2', 'failed', { error: 'Validation error' });
    assert.equal(failed2.status, 'failed');
  });

  test('rejects illegal reversals and skips in state transitions', async () => {
    const ledger = new ProductionJobLedger(ledgerPath);
    await ledger.upsert({ job_id: 'j-rev', shot_id: 's1', input_hash: 'h1' });
    await ledger.transition('j-rev', 'running');
    await ledger.transition('j-rev', 'completed', { output_path: 'out.mp4' });

    // completed -> running (illegal reversal)
    await assert.rejects(
      () => ledger.transition('j-rev', 'running'),
      (err) => err instanceof IllegalTransitionError || /Illegal transition/i.test(err.message)
    );

    // completed -> prepared (illegal reversal)
    await assert.rejects(
      () => ledger.transition('j-rev', 'prepared'),
      (err) => err instanceof IllegalTransitionError || /Illegal transition/i.test(err.message)
    );

    // completed -> failed
    await assert.rejects(
      () => ledger.transition('j-rev', 'failed'),
      (err) => err instanceof IllegalTransitionError || /Illegal transition/i.test(err.message)
    );

    // prepared -> completed (illegal skip)
    await ledger.upsert({ job_id: 'j-skip', shot_id: 's2', input_hash: 'h2' });
    await assert.rejects(
      () => ledger.transition('j-skip', 'completed'),
      (err) => err instanceof IllegalTransitionError || /Illegal transition/i.test(err.message)
    );

    // running -> prepared (illegal reversal)
    await ledger.transition('j-skip', 'running');
    await assert.rejects(
      () => ledger.transition('j-skip', 'prepared'),
      (err) => err instanceof IllegalTransitionError || /Illegal transition/i.test(err.message)
    );

    // non-existent job transition
    await assert.rejects(
      () => ledger.transition('non-existent', 'running'),
      /Job not found/i
    );
  });

  test('upsert rejects illegal status reversals on existing jobs', async () => {
    const ledger = new ProductionJobLedger(ledgerPath);
    await ledger.upsert({ job_id: 'j-up', shot_id: 's1', input_hash: 'h1' });
    await ledger.transition('j-up', 'running');
    await ledger.transition('j-up', 'completed');

    // Attempt to reverse to running via upsert
    await assert.rejects(
      () => ledger.upsert({ job_id: 'j-up', status: 'running' }),
      (err) => err instanceof IllegalTransitionError || /Illegal transition/i.test(err.message)
    );

    // Terminal jobs are immutable through an idempotent upsert without a new transition.
    const unchanged = await ledger.upsert({ job_id: 'j-up', output_path: 'new-path.mp4' });
    assert.equal(unchanged.output_path, null);
    assert.equal(unchanged.status, 'completed');
  });

  test('findByInputHash finds reusable completed job and supports fallback/filtering', async () => {
    const ledger = new ProductionJobLedger(ledgerPath);
    const hashA = 'hash-common-prompt';

    // Job 1 failed in the past
    await ledger.upsert({ job_id: 'j-old-failed', shot_id: 's1', input_hash: hashA });
    await ledger.transition('j-old-failed', 'running');
    await ledger.transition('j-old-failed', 'failed');

    // Job 2 succeeded later with the same input_hash
    await ledger.upsert({ job_id: 'j-succeeded', shot_id: 's1', input_hash: hashA });
    await ledger.transition('j-succeeded', 'running');
    await ledger.transition('j-succeeded', 'completed', { output_path: 'cached-video.mp4' });

    // findByInputHash should return the reusable completed job
    const reusable = await ledger.findByInputHash(hashA);
    assert.ok(reusable);
    assert.equal(reusable.job_id, 'j-succeeded');
    assert.equal(reusable.status, 'completed');
    assert.equal(reusable.output_path, 'cached-video.mp4');

    // Querying non-existent hash returns null
    const notFound = await ledger.findByInputHash('hash-non-existent');
    assert.equal(notFound, null);

    // Can filter explicitly by status
    const failedMatch = await ledger.findByInputHash(hashA, { status: 'failed' });
    assert.equal(failedMatch.job_id, 'j-old-failed');
  });

  test('list deduplicates multiple lines per job_id and supports filter', async () => {
    const ledger = new ProductionJobLedger(ledgerPath);
    await ledger.upsert({ job_id: 'job-1', shot_id: 'shot-a', input_hash: 'h1' });
    await ledger.upsert({ job_id: 'job-2', shot_id: 'shot-b', input_hash: 'h2' });
    await ledger.transition('job-1', 'running');
    await ledger.transition('job-1', 'completed', { output_path: 'a.mp4' });

    const all = await ledger.list();
    assert.equal(all.length, 2);
    const j1 = all.find((j) => j.job_id === 'job-1');
    const j2 = all.find((j) => j.job_id === 'job-2');
    assert.equal(j1.status, 'completed');
    assert.equal(j2.status, 'prepared');

    // Filter by shot_id
    const filteredShot = await ledger.list({ shot_id: 'shot-a' });
    assert.equal(filteredShot.length, 1);
    assert.equal(filteredShot[0].job_id, 'job-1');

    // Filter by predicate function
    const runningOrCompleted = await ledger.list((j) => j.status === 'completed');
    assert.equal(runningOrCompleted.length, 1);
    assert.equal(runningOrCompleted[0].job_id, 'job-1');
  });

  test('recovers state from jobs.jsonl across separate ledger instances (simulating restart)', async () => {
    const ledger1 = new ProductionJobLedger(ledgerPath);
    await ledger1.upsert({ job_id: 'j-persist', shot_id: 'shot-1', input_hash: 'hash-1' });
    await ledger1.transition('j-persist', 'running', { remote_task_id: 'job-77' });
    await ledger1.transition('j-persist', 'completed', { output_path: 'persisted.mp4' });

    // Create a new instance pointing to same file path (host restart)
    const ledger2 = new ProductionJobLedger(ledgerPath);
    const recovered = await ledger2.findByInputHash('hash-1');
    assert.ok(recovered);
    assert.equal(recovered.job_id, 'j-persist');
    assert.equal(recovered.status, 'completed');
    assert.equal(recovered.remote_task_id, 'job-77');
    assert.equal(recovered.output_path, 'persisted.mp4');
  });

  test('concurrent append under single-process lock does not lose lines or corrupt JSON', async () => {
    const ledger = new ProductionJobLedger(ledgerPath);
    const count = 40;

    // Concurrently upsert 40 jobs
    await Promise.all(
      Array.from({ length: count }, (_, i) =>
        ledger.upsert({
          job_id: `concur-${i}`,
          shot_id: `shot-${i % 5}`,
          input_hash: `hash-${i}`,
        })
      )
    );

    // Concurrently transition all 40 jobs to running
    await Promise.all(
      Array.from({ length: count }, (_, i) =>
        ledger.transition(`concur-${i}`, 'running', {
          remote_task_id: `remote-${i}`,
        })
      )
    );

    // Concurrently transition even indices to completed, odd indices to failed
    await Promise.all(
      Array.from({ length: count }, (_, i) => {
        const nextStatus = i % 2 === 0 ? 'completed' : 'failed';
        const patch = i % 2 === 0 ? { output_path: `out-${i}.mp4` } : { error: `err-${i}` };
        return ledger.transition(`concur-${i}`, nextStatus, patch);
      })
    );

    // Verify raw file line count: exactly count * 3 = 120 lines
    const raw = readFileSync(ledgerPath, 'utf8');
    const lines = raw.trim().split('\n');
    assert.equal(lines.length, count * 3, 'Raw line count must strictly equal 120 without lost lines');

    // Verify each line is valid JSON with valid fields
    for (const line of lines) {
      assert.doesNotThrow(() => JSON.parse(line));
      const parsed = JSON.parse(line);
      assert.ok(parsed.job_id);
      assert.ok(parsed.shot_id);
      assert.ok(parsed.input_hash);
      assert.ok(parsed.status);
      assert.ok(parsed.updated_at);
    }

    // Verify list() has exactly 40 deduplicated jobs with final states
    const jobs = await ledger.list();
    assert.equal(jobs.length, count);
    for (let i = 0; i < count; i++) {
      const job = jobs.find((j) => j.job_id === `concur-${i}`);
      assert.ok(job);
      if (i % 2 === 0) {
        assert.equal(job.status, 'completed');
        assert.equal(job.output_path, `out-${i}.mp4`);
      } else {
        assert.equal(job.status, 'failed');
        assert.equal(job.error, `err-${i}`);
      }
    }
  });

  test('protects immutable identity fields and rejects new terminal jobs', async () => {
    const ledger = new ProductionJobLedger(ledgerPath);
    await assert.rejects(
      () => ledger.upsert({ job_id: 'bad-terminal', shot_id: 's1', input_hash: 'h1', status: 'completed' }),
      /must start in prepared/
    );
    await ledger.upsert({ job_id: 'immutable', shot_id: 's1', input_hash: 'h1' });
    await assert.rejects(
      () => ledger.upsert({ job_id: 'immutable', shot_id: 's2' }),
      /Cannot change shot_id/
    );
    await assert.rejects(
      () => ledger.transition('immutable', 'running', { input_hash: 'h2' }),
      /Cannot change input_hash/
    );
  });

  test('normalizes numeric timestamps and survives a corrupted JSON line', async () => {
    const ledger = new ProductionJobLedger(ledgerPath);
    await ledger.upsert({ job_id: 'timestamped', shot_id: 's1', input_hash: 'h1', updated_at: Date.now() });
    writeFileSync(ledgerPath, readFileSync(ledgerPath, 'utf8') + '{truncated-json\n', 'utf8');
    const recovered = await ledger.findByInputHash('h1');
    assert.ok(recovered);
    assert.match(recovered.updated_at, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual(await ledger.list(), [recovered]);
  });

  test('compact safely rewrites jobs.jsonl with deduplicated latest state', async () => {
    const ledger = new ProductionJobLedger(ledgerPath);
    await ledger.upsert({ job_id: 'j-c1', shot_id: 's1', input_hash: 'h1' });
    await ledger.transition('j-c1', 'running');
    await ledger.transition('j-c1', 'completed', { output_path: 'final.mp4' });

    // 3 lines in file before compact
    const beforeLines = readFileSync(ledgerPath, 'utf8').trim().split('\n');
    assert.equal(beforeLines.length, 3);

    await ledger.compact();

    // 1 line in file after compact
    const afterLines = readFileSync(ledgerPath, 'utf8').trim().split('\n');
    assert.equal(afterLines.length, 1);
    const parsed = JSON.parse(afterLines[0]);
    assert.equal(parsed.job_id, 'j-c1');
    assert.equal(parsed.status, 'completed');
    assert.equal(parsed.output_path, 'final.mp4');
  });
});
