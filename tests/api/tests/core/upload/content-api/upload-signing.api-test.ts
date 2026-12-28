import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type TestApp } from '../../../helpers';
import { asRq, fixture, type Rq } from '../utils/upload-files';

let ctx: TestApp;
let rq: Rq;

const setPrivate = (value: boolean) =>
  runInServer(ctx.server, 'upload-signing', 'setPrivate', { value });

const uploadFile = (fileName = 'rec.jpg') => {
  return rq({
    method: 'POST',
    url: '/upload',
    formData: {
      files: fixture(fileName),
    },
  });
};

describe('Content API upload controller URL signing', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'upload-content-api-signing',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/upload-signing.js'));
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });
    rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));
  });

  afterAll(stopAllServers);

  describe('Private provider', () => {
    beforeAll(async () => {
      await setPrivate(true);
    });

    test('POST /upload returns signed URLs', async () => {
      const res = await uploadFile();

      expect(res.statusCode).toBe(201);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].url).toMatch(/^signed:/);
      expect(res.body[0].isUrlSigned).toBe(true);
    });

    test('GET /upload/files returns signed URLs', async () => {
      const res = await rq({ method: 'GET', url: '/upload/files' });

      expect(res.statusCode).toBe(200);
      expect(res.body.length).toBeGreaterThan(0);
      for (const file of res.body) {
        expect(file.url).toMatch(/^signed:/);
        expect(file.isUrlSigned).toBe(true);
      }
    });

    test('GET /upload/files/:id returns signed URL', async () => {
      const uploadRes = await uploadFile();
      expect(uploadRes.statusCode).toBe(201);
      const fileId = uploadRes.body[0].id;

      const res = await rq({ method: 'GET', url: `/upload/files/${fileId}` });

      expect(res.statusCode).toBe(200);
      expect(res.body.url).toMatch(/^signed:/);
      expect(res.body.isUrlSigned).toBe(true);
    });

    test('DELETE /upload/files/:id returns signed URL', async () => {
      const uploadRes = await uploadFile();
      expect(uploadRes.statusCode).toBe(201);
      const fileId = uploadRes.body[0].id;

      const res = await rq({ method: 'DELETE', url: `/upload/files/${fileId}` });

      expect(res.statusCode).toBe(200);
      expect(res.body.url).toMatch(/^signed:/);
      expect(res.body.isUrlSigned).toBe(true);
    });
  });

  describe('Public provider', () => {
    beforeAll(async () => {
      await setPrivate(false);
    });

    test('POST /upload returns unsigned URLs', async () => {
      const res = await uploadFile();

      expect(res.statusCode).toBe(201);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].url).not.toMatch(/^signed:/);
      expect(res.body[0].isUrlSigned).toBe(false);
    });

    test('GET /upload/files returns unsigned URLs', async () => {
      const res = await rq({ method: 'GET', url: '/upload/files' });

      expect(res.statusCode).toBe(200);
      expect(res.body.length).toBeGreaterThan(0);
      for (const file of res.body) {
        expect(file.url).not.toMatch(/^signed:/);
        expect(file.isUrlSigned).toBe(false);
      }
    });

    test('GET /upload/files/:id returns unsigned URL', async () => {
      const uploadRes = await uploadFile();
      expect(uploadRes.statusCode).toBe(201);
      const fileId = uploadRes.body[0].id;

      const res = await rq({ method: 'GET', url: `/upload/files/${fileId}` });

      expect(res.statusCode).toBe(200);
      expect(res.body.url).not.toMatch(/^signed:/);
      expect(res.body.isUrlSigned).toBe(false);
    });
  });
});
