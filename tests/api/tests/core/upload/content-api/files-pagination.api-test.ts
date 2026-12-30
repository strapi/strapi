import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient, setupApp } from '../../../helpers';
import { asRq, fixture, type Rq } from '../utils/upload-files';

let rq: Rq;

const uploadFile = (rq: Rq, filename = 'rec.jpg') =>
  rq({
    method: 'POST',
    url: '/upload',
    formData: {
      files: fixture('rec.jpg'),
      fileInfo: JSON.stringify({ name: filename }),
    },
  });

describe('Upload content API - GET /upload/files/page (pagination)', () => {
  beforeAll(async () => {
    const ctx = await setupApp({
      name: 'upload-content-api-files-pagination',
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });
    rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));

    // Seed a few files so pagination has something to slice.
    for (let i = 0; i < 5; i += 1) {
      const res = await uploadFile(rq, `paginated-${i}.jpg`);
      expect(res.statusCode).toBe(201);
    }
  });

  afterAll(stopAllServers);

  test('returns the { data, meta: { pagination } } envelope', async () => {
    const res = await rq({ method: 'GET', url: '/upload/files/page' });

    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.meta).toBeDefined();
    expect(res.body.meta.pagination).toEqual(
      expect.objectContaining({
        page: 1,
        pageSize: expect.any(Number),
        pageCount: expect.any(Number),
        total: expect.any(Number),
      })
    );
    expect(res.body.meta.pagination.total).toBeGreaterThanOrEqual(5);
  });

  test('honors pagination[pageSize] and pagination[page]', async () => {
    const res = await rq({
      method: 'GET',
      url: '/upload/files/page',
      qs: { pagination: { page: 1, pageSize: 2 } },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.meta.pagination).toEqual(expect.objectContaining({ page: 1, pageSize: 2 }));

    const page2 = await rq({
      method: 'GET',
      url: '/upload/files/page',
      qs: { pagination: { page: 2, pageSize: 2 } },
    });

    expect(page2.statusCode).toBe(200);
    expect(page2.body.meta.pagination.page).toBe(2);
    // The two pages must not overlap.
    const ids1: Data.ID[] = res.body.data.map((f: { id: Data.ID }) => f.id);
    const ids2 = new Set<Data.ID>(page2.body.data.map((f: { id: Data.ID }) => f.id));
    expect(ids1.filter((id) => ids2.has(id))).toHaveLength(0);
  });

  test('honors offset-based pagination[start]/pagination[limit]', async () => {
    const res = await rq({
      method: 'GET',
      url: '/upload/files/page',
      qs: { pagination: { start: 0, limit: 3 } },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveLength(3);
    expect(res.body.meta.pagination).toEqual(
      expect.objectContaining({ start: 0, limit: 3, total: expect.any(Number) })
    );
  });

  test('returns every file when pagination[limit]=-1', async () => {
    const res = await rq({
      method: 'GET',
      url: '/upload/files/page',
      qs: { pagination: { start: 0, limit: -1 } },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(5);
    expect(res.body.data).toHaveLength(res.body.meta.pagination.total);
  });

  test('omits total/pageCount when pagination[withCount]=false', async () => {
    const res = await rq({
      method: 'GET',
      url: '/upload/files/page',
      qs: { pagination: { page: 1, pageSize: 2, withCount: false } },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.meta.pagination).not.toHaveProperty('total');
    expect(res.body.meta.pagination).not.toHaveProperty('pageCount');
  });

  test('the legacy GET /upload/files endpoint still returns a flat array', async () => {
    const res = await rq({ method: 'GET', url: '/upload/files' });

    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).not.toHaveProperty('meta');
  });

  test('the legacy GET /upload/files endpoint ignores pagination and returns every file', async () => {
    const all = await rq({ method: 'GET', url: '/upload/files' });

    const res = await rq({
      method: 'GET',
      url: '/upload/files',
      qs: { pagination: { page: 1, pageSize: 2 } },
    });

    expect(res.statusCode).toBe(200);
    expect(all.body.length).toBeGreaterThanOrEqual(5);
    expect(res.body).toHaveLength(all.body.length);
  });
});
