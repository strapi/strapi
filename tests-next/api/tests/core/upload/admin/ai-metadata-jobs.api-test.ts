import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/upload-files';

/**
 * The server runs in Europe/Paris (`TZ`), so the DST case below can fail on Postgres and MySQL
 * whatever the time zone of the machine or CI runner.
 */

// The bound `failInterruptedJobs` uses, kept here so the test reads in plain numbers
const STALE_AFTER_MS = 2 * 60_000;

let ctx: TestApp;
let rq: Rq;

const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
  runInServer<T>(ctx.server, 'ai-metadata-jobs', action, args);

const jobs = {
  createJob: () => run<Data.ID>('createJob'),
  updateJob: (jobId: Data.ID, updates: { heartbeatAtMs: number | null }) =>
    run('updateJob', { jobId, updates }),
};

/** A job left `processing`, whose server last wrote its heartbeat `ageMs` ago */
const createProcessingJob = async (ageMs: number) => {
  const jobId = await jobs.createJob();
  await jobs.updateJob(jobId, { heartbeatAtMs: Date.now() - ageMs });
  return jobId;
};

const getLatest = () => rq({ method: 'GET', url: '/upload/ai-metadata-jobs/latest' });

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-ai-metadata-jobs',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/ai-metadata-jobs.js'));
    },
    env: { TZ: 'Europe/Paris' },
  });
});

afterAll(stopAllServers);

describe('GET /upload/ai-metadata-jobs/latest', () => {
  beforeAll(async () => {
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterEach(async () => {
    await run('useRealTimers');
    await run('deleteJobs');
  });

  test('fails the latest job once the server running it stopped writing its heartbeat', async () => {
    const jobId = await createProcessingJob(STALE_AFTER_MS + 1_000);

    const res = await getLatest();

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ id: jobId, status: 'failed' });
    expect(res.body.completedAt).not.toBeNull();
  });

  test('fails a job created before jobs had a heartbeat', async () => {
    const jobId = await jobs.createJob();
    await jobs.updateJob(jobId, { heartbeatAtMs: null });

    const res = await getLatest();

    expect(res.body).toMatchObject({ id: jobId, status: 'failed' });
  });

  test('leaves the latest job processing while another server writes its heartbeat', async () => {
    const jobId = await createProcessingJob(10_000);

    const res = await getLatest();

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ id: jobId, status: 'processing', completedAt: null });
  });

  test('leaves a live job processing right after a DST fall-back', async () => {
    // Europe/Paris falls back at 01:00 UTC, so 02:00:50 local comes after 02:59:00 local. Postgres
    // and MySQL store a `datetime` as local wall time, so a heartbeat compared as a `datetime`
    // looked older than the cutoff and the live job was failed for two minutes.
    expect(await run('timeZone')).toBe('Europe/Paris');

    // Only `Date` is faked, in the server; the database driver and the HTTP stack keep their real
    // timers
    await run('setSystemTime', { now: new Date('2026-10-25T01:00:50Z').getTime() });
    const jobId = await jobs.createJob();

    await run('setSystemTime', { now: new Date('2026-10-25T01:01:00Z').getTime() });
    const res = await getLatest();

    expect(res.body).toMatchObject({ id: jobId, status: 'processing' });
  });
});
