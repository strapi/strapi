/**
 * Validates plugin::upload.concurrentUploadSize via real POST /upload requests.
 *
 * Uses plain-text files so each asset performs a single provider upload (no thumbnails).
 * Instruments the filesystem provider API to count peak concurrent uploads
 * (server/upload-concurrency.js).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type Client, type TestApp } from '../../../helpers';
import { toFormData } from '../utils/upload-files';

let ctx: TestApp;
let api: Client;

const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
  runInServer<T>(ctx.server, 'upload-concurrency', action, args);

const setConcurrentUploadSize = (value: number) => run('setConcurrentUploadSize', { value });

/** A multipart `files[]` upload, one `text/plain` part per fixture. */
async function postPlainTextMultipartUpload(fixtures: Array<{ path: string; filename: string }>) {
  return api.post('/upload', {
    formData: toFormData({
      files: fixtures.map(({ path: filePath, filename }) => ({
        path: filePath,
        filename,
        contentType: 'text/plain',
      })),
    }),
  });
}

function createDistinctTextFixtures(count: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-upload-concurrency-'));
  const paths: string[] = [];

  for (let i = 0; i < count; i += 1) {
    const filePath = path.join(dir, `order-${i}.txt`);
    fs.writeFileSync(filePath, `content-${i}-${Date.now()}-${Math.random()}`, 'utf8');
    paths.push(filePath);
  }

  const cleanup = () => {
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { paths, cleanup };
}

function createSizedTextFixtures(sizes: number[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-upload-pairing-'));
  const paths = sizes.map((size, i) => {
    const filePath = path.join(dir, `pair-${i}.txt`);
    fs.writeFileSync(filePath, 'x'.repeat(size), 'utf8');
    return filePath;
  });

  const cleanup = () => {
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { paths, cleanup };
}

describe('Upload plugin — concurrentUploadSize (API)', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'upload-content-api-concurrency',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/upload-concurrency.js'));
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });
    api = createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
    await run('attach');
  });

  afterAll(stopAllServers);

  afterEach(async () => {
    await run('reset');
    await setConcurrentUploadSize(1);
  });

  describe('POST /upload with multiple `.txt` files', () => {
    test('concurrentUploadSize 1 caps peak concurrent provider uploads at 1', async () => {
      await setConcurrentUploadSize(1);

      const { paths, cleanup } = createDistinctTextFixtures(4);

      try {
        const res = await postPlainTextMultipartUpload(
          paths.map((filePath, i) => ({
            path: filePath,
            filename: `order-${i}.txt`,
          }))
        );

        expect(res.status).toBe(201);
        expect(res.body).toHaveLength(4);
        expect(await run('getMaxConcurrent')).toBe(1);
      } finally {
        cleanup();
      }
    });

    test('concurrentUploadSize 3 allows peak concurrent provider uploads up to 3', async () => {
      await setConcurrentUploadSize(3);

      const { paths, cleanup } = createDistinctTextFixtures(10);

      try {
        const res = await postPlainTextMultipartUpload(
          paths.map((filePath, i) => ({
            path: filePath,
            filename: `order-${i}.txt`,
          }))
        );

        expect(res.status).toBe(201);
        expect(res.body).toHaveLength(10);
        expect(await run('getMaxConcurrent')).toBe(3);
      } finally {
        cleanup();
      }
    });

    // Skipped: the multipart parser lists the files in the order their temporary copies finish
    // writing, not in the order they were sent, so the order changes from one run to the next.
    // The fix is https://github.com/strapi/strapi/pull/28966.
    test.skip('response file order matches the multipart file order', async () => {
      await setConcurrentUploadSize(2);

      const { paths, cleanup } = createDistinctTextFixtures(5);

      try {
        const res = await postPlainTextMultipartUpload(
          paths.map((filePath, i) => ({
            path: filePath,
            filename: `order-${i}.txt`,
          }))
        );

        expect(res.status).toBe(201);
        expect(res.body.map((entry: { name: string }) => entry.name)).toEqual([
          'order-0.txt',
          'order-1.txt',
          'order-2.txt',
          'order-3.txt',
          'order-4.txt',
        ]);
      } finally {
        cleanup();
      }
    });

    // Skipped for the same reason as the order test above.
    test.skip('each fileInfo is saved on the file sent at its position', async () => {
      // fileInfo replaces the names, so the sizes (in KB in the response) tell the files apart.
      const sizes = [2_000_000, 2_000, 3_000, 4_000];
      const { paths, cleanup } = createSizedTextFixtures(sizes);

      try {
        const res = await api.post('/upload', {
          formData: toFormData({
            files: paths.map((filePath) => ({ path: filePath, contentType: 'text/plain' })),
            fileInfo: sizes.map((_, i) =>
              JSON.stringify({
                name: `info-${i}`,
                alternativeText: `alt-${i}`,
                caption: `cap-${i}`,
              })
            ),
          }),
        });

        expect(res.status).toBe(201);
        expect(
          sizes.map((size) =>
            res.body.find((entry: { size: number }) => entry.size === size / 1000)
          )
        ).toMatchObject(
          sizes.map((_, i) => ({
            name: `info-${i}`,
            alternativeText: `alt-${i}`,
            caption: `cap-${i}`,
          }))
        );
      } finally {
        cleanup();
      }
    });
  });
});
