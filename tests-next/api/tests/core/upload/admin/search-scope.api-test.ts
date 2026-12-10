import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, fixture, type Rq } from '../utils/upload-files';

interface Folder {
  id: Data.ID;
  path: string;
}

let ctx: TestApp;
let rq: Rq;
const data: { folders: Record<string, Folder> } = {
  folders: {},
};

const createFolder = async (name: string, parent: Data.ID | null = null): Promise<Folder> => {
  const res = await rq({
    method: 'POST',
    url: '/upload/folders',
    body: { name, parent },
  });
  expect(res.statusCode).toBe(201);
  return res.body.data;
};

const createFile = async (name: string, folder: Data.ID | null = null) => {
  const res = await rq({
    method: 'POST',
    url: '/upload',
    formData: {
      files: fixture('rec.jpg'),
      fileInfo: JSON.stringify({ name, folder }),
    },
  });
  expect(res.statusCode).toBe(201);
  return res.body[0];
};

beforeAll(async () => {
  ctx = await setupApp({ name: 'upload-search-scope' });
});

afterAll(stopAllServers);

describe('Search limited to a folder (admin)', () => {
  beforeAll(async () => {
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    data.folders.outer = await createFolder('scope-outer');
    data.folders.inner = await createFolder('scope-inner', data.folders.outer.id);
    data.folders.sibling = await createFolder('scope-sibling');

    await createFile('scope-root.jpg');
    await createFile('scope-outer.jpg', data.folders.outer.id);
    await createFile('scope-inner.jpg', data.folders.inner.id);
    await createFile('scope-sibling.jpg', data.folders.sibling.id);
  });

  test('files: matches the folder and its subfolders by folderPath', async () => {
    const { path: outerPath } = data.folders.outer;

    const res = await rq({
      method: 'GET',
      url: '/upload/files',
      qs: {
        _q: 'scope-',
        filters: {
          $and: [
            {
              $or: [{ folderPath: outerPath }, { folderPath: { $startsWith: `${outerPath}/` } }],
            },
          ],
        },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.results.map((file: { name: string }) => file.name).sort()).toEqual([
      'scope-inner.jpg',
      'scope-outer.jpg',
    ]);
  });

  test('folders: matches only subfolders, at any depth', async () => {
    const { path: outerPath } = data.folders.outer;

    const res = await rq({
      method: 'GET',
      url: '/upload/folders',
      qs: {
        _q: 'scope-',
        filters: { $and: [{ path: { $startsWith: `${outerPath}/` } }] },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.map((folder: { name: string }) => folder.name)).toEqual(['scope-inner']);
  });
});
