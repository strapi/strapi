import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/upload-files';

let ctx: TestApp;
let rq: Rq;

const createFolder = async (name: string, parent: Data.ID | null = null) => {
  const res = await rq({
    method: 'POST',
    url: '/upload/folders',
    body: { name, parent },
  });
  expect(res.statusCode).toBe(201);
  return res.body.data;
};

beforeAll(async () => {
  ctx = await setupApp({ name: 'upload-folder-structure' });
});

afterAll(stopAllServers);

describe('Folder structure', () => {
  beforeAll(async () => {
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    const rootFolder1 = await createFolder('folder1');
    await createFolder('folder2');
    const nestedFolder1a = await createFolder('folder1A', rootFolder1.id);
    await createFolder('folder1B', rootFolder1.id);
    await createFolder('folder1A1', nestedFolder1a.id);
  });

  describe('Read', () => {
    test('get structure', async () => {
      const res = await rq({
        method: 'GET',
        url: '/upload/folder-structure',
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject({
        data: [
          {
            children: [
              {
                children: [{ children: [], id: expect.anything(), name: 'folder1A1' }],
                id: expect.anything(),
                name: 'folder1A',
              },
              { children: [], id: expect.anything(), name: 'folder1B' },
            ],
            id: expect.anything(),
            name: 'folder1',
          },
          { children: [], id: expect.anything(), name: 'folder2' },
        ],
      });
    });
  });
});
