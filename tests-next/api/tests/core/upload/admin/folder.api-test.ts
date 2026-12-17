import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  databaseFromEnv,
  queryDb,
  runInServer,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, fixture, type Rq, type RqResponse } from '../utils/upload-files';

interface Folder {
  id: Data.ID;
  name: string;
  pathId: number;
  path: string;
  createdAt: string;
  updatedAt: string;
}

let ctx: TestApp;
let rq: Rq;
let adminToken: string | undefined;
const data: { folders: Folder[] } = {
  folders: [],
};

const rootPathRegex = /^\/[0-9]*$/i;
const getFolderPathRegex = (pathId: number) => new RegExp(`^/${pathId}/[0-9]*$`, 'i');

const pick = <T extends object>(object: T, keys: string[]) => {
  const picked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(object)) {
    if (keys.includes(key)) {
      picked[key] = value;
    }
  }
  return picked;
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

const createAFile = async (parent: Data.ID | null = null) => {
  const res = await rq({
    method: 'POST',
    url: '/upload',
    formData: {
      files: fixture('rec.jpg'),
      fileInfo: JSON.stringify({ folder: parent }),
    },
  });
  expect(res.statusCode).toBe(201);
  return res.body[0];
};

const races = <T = unknown>(action: string, args?: Record<string, unknown>) =>
  runInServer<T>(ctx.server, 'folder-races', action, args);

// Delete the folder (as another admin would) right after the request validation has checked
// that it exists, so the request handler looks up a folder that is gone.
const deleteFolderOnceValidated = async (folderId: Data.ID, request: () => Promise<RqResponse>) => {
  await races('deleteFolderOnceValidated', { folderId, url: ctx.server.url, token: adminToken });

  let res: RqResponse;
  let deleteRes: { status: number } | null;
  try {
    res = await request();
  } finally {
    ({ deleteRes } = await races<{ deleteRes: { status: number } | null }>('stopDeletingFolder'));
  }
  return { res, deleteRes };
};

const isSqlite = databaseFromEnv().client === 'sqlite';

// Pause a move inside its transaction, right after it looked up (and locked) the destination
// and before it rewrites the parent link, and run `duringPause` there.
const pauseMoveAfterDestinationLookup = async <T>(
  request: () => Promise<RqResponse>,
  duringPause: () => Promise<T>
) => {
  await races('pauseMoveAfterDestinationLookup');

  let paused: boolean;
  let res: RqResponse;
  let pauseResult: T | undefined;
  try {
    const pending = request();
    const reached = await Promise.race([
      races('waitForMovePause').then(() => true),
      pending.then(() => false),
    ]);
    if (reached) {
      pauseResult = await duringPause();
      await races('resumeMove');
    }
    res = await pending;
  } finally {
    ({ paused } = await races<{ paused: boolean }>('stopPausingMoves'));
  }

  expect(paused).toBe(true);
  return { res, pauseResult };
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-folder',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/folder-races.js'));
    },
  });
});

afterAll(stopAllServers);

describe('Folder', () => {
  beforeAll(async () => {
    const admin = await createAdminClient(ctx.server, SUPER_ADMIN);
    rq = asRq(admin);
    adminToken = admin.token;
  });

  describe('create', () => {
    test('Can create a folder at root level', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload/folders',
        body: {
          name: 'folder 1',
          parent: null,
        },
      });

      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        id: expect.anything(),
        name: 'folder 1',
        pathId: expect.any(Number),
        path: expect.stringMatching(rootPathRegex),
        createdAt: expect.anything(),
        updatedAt: expect.anything(),
      });
      expect(res.body.data.pathId.toString()).toBe(res.body.data.path.split('/').pop());

      data.folders.push(res.body.data);
    });

    test('Can create a folder inside another folder', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload/folders',
        body: {
          name: 'folder-2',
          parent: data.folders[0].id,
        },
      });

      expect(res.body.data).toMatchObject({
        id: expect.anything(),
        name: 'folder-2',
        pathId: expect.any(Number),
        path: expect.stringMatching(getFolderPathRegex(data.folders[0].pathId)),
        createdAt: expect.anything(),
        updatedAt: expect.anything(),
      });
      expect(res.body.data.pathId.toString()).toBe(res.body.data.path.split('/').pop());

      data.folders.push(res.body.data);
    });

    test('Cannot create a folder with duplicated name at root level', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload/folders',
        body: {
          name: 'folder 1',
          parent: null,
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('A folder with this name already exists');
    });

    test('Cannot create a folder with duplicated name inside a folder', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload/folders',
        body: {
          name: 'folder-2',
          parent: data.folders[0].id,
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('A folder with this name already exists');
    });

    test('Cannot create a folder inside a folder that does not exist', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload/folders',
        body: {
          name: 'folder-3',
          parent: 99999,
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('parent folder does not exist');
    });

    test('Cannot create a folder inside a folder deleted after the request was validated', async () => {
      const parent = await createFolder('parent deleted during create');

      const { res, deleteRes } = await deleteFolderOnceValidated(parent.id, () =>
        rq({
          method: 'POST',
          url: '/upload/folders',
          body: { name: 'child of a deleted folder', parent: parent.id },
        })
      );

      expect(deleteRes?.status).toBe(200);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ValidationError',
        message: 'parent folder does not exist',
      });
    });

    test('Cannot create a folder with name containing a slash', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload/folders',
        body: {
          name: 'folder 1/2',
          parent: null,
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('name cannot contain slashes');
    });

    test.each([[' abc'], [' abc '], ['abc '], ['   abc    '], ['   abc    ']])(
      'Cannot create a folder with name starting or ending with a whitespace (%j)',
      async (name: string) => {
        const res = await rq({
          method: 'POST',
          url: '/upload/folders',
          body: {
            name,
            parent: null,
          },
        });

        expect(res.status).toBe(400);
        expect(res.body.error.message).toBe('name cannot start or end with a whitespace');
      }
    );
  });

  describe('read', () => {
    test('Can read a folder', async () => {
      const res = await rq({
        method: 'GET',
        url: `/upload/folders/${data.folders[0].id}`,
      });

      expect(res.body.data).toMatchObject({
        ...pick(data.folders[0], ['id', 'name', 'pathId', 'path', 'createdAt', 'updatedAt']),
        children: {
          count: expect.anything(),
        },
        files: {
          count: expect.anything(),
        },
      });
    });

    test('Can read a folder & populate its parent', async () => {
      const res = await rq({
        method: 'GET',
        url: `/upload/folders/${data.folders[1].id}`,
        qs: {
          populate: 'parent',
        },
      });

      expect(res.body.data).toMatchObject({
        ...pick(data.folders[1], ['id', 'name', 'pathId', 'path', 'createdAt', 'updatedAt']),
        parent: {
          id: expect.any(Number),
        },
      });
    });

    test('Return 404 when folder does not exist', async () => {
      const res = await rq({
        method: 'GET',
        url: '/upload/folders/99999',
      });

      expect(res.status).toBe(404);
    });

    test('Can read folders', async () => {
      const res = await rq({
        method: 'GET',
        url: '/upload/folders',
      });

      expect(res.body.data).toEqual(
        expect.arrayContaining([
          {
            ...data.folders[0],
            children: { count: 1 },
            files: { count: 0 },
          },
          {
            ...data.folders[1],
            children: { count: 0 },
            files: { count: 0 },
          },
        ])
      );
    });

    test('Returns every folder and no pagination metadata unless a page is requested', async () => {
      const res = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { sort: 'id:ASC' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.pagination).toBeUndefined();
      expect(res.body.data.length).toBeGreaterThanOrEqual(data.folders.length);
    });

    test('Can read folders page by page', async () => {
      const all = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { sort: 'id:ASC' },
      });
      const total = all.body.data.length;

      const firstPage = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { page: 1, pageSize: 1, sort: 'id:ASC' },
      });

      expect(firstPage.statusCode).toBe(200);
      expect(firstPage.body.data).toEqual([all.body.data[0]]);
      expect(firstPage.body.pagination).toEqual({ page: 1, pageSize: 1, pageCount: total, total });

      const secondPage = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { page: 2, pageSize: 1, sort: 'id:ASC' },
      });

      expect(secondPage.statusCode).toBe(200);
      expect(secondPage.body.data).toEqual([all.body.data[1]]);
      expect(secondPage.body.pagination).toEqual({ page: 2, pageSize: 1, pageCount: total, total });
    });

    test('Can paginate a folder search', async () => {
      // Both fixture folders ('folder 1', 'folder-2') match, so a page of 1
      // proves that `total` counts the matches rather than the page.
      const all = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { _q: 'folder', sort: 'id:ASC' },
      });
      const total = all.body.data.length;

      expect(total).toBeGreaterThanOrEqual(2);

      const res = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { _q: 'folder', page: 1, pageSize: 1, sort: 'id:ASC' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toEqual([all.body.data[0]]);
      expect(res.body.pagination).toEqual({ page: 1, pageSize: 1, pageCount: total, total });
    });

    test('Rejects an invalid pageSize', async () => {
      const res = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { page: 1, pageSize: -1 },
      });

      expect(res.statusCode).toBe(400);
    });

    test('Rejects a pageSize or offset past the safe integer range', async () => {
      const hugePageSize = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { page: 1, pageSize: '99999999999999999999' },
      });

      expect(hugePageSize.statusCode).toBe(400);
      expect(hugePageSize.body.error.name).toBe('PaginationError');

      const hugeOffset = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { page: 1000000000, pageSize: 1000000000 },
      });

      expect(hugeOffset.statusCode).toBe(400);
      expect(hugeOffset.body.error.name).toBe('PaginationError');
    });

    test('Can slice folders with start and limit, without pagination metadata', async () => {
      const all = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { sort: 'id:ASC' },
      });

      const res = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { start: 1, limit: 1, sort: 'id:ASC' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toEqual([all.body.data[1]]);
      expect(res.body.pagination).toBeUndefined();
    });

    test('Rejects a limit or start past the safe integer range', async () => {
      const hugeLimit = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { limit: '99999999999999999999' },
      });

      expect(hugeLimit.statusCode).toBe(400);
      expect(hugeLimit.body.error.name).toBe('PaginationError');

      const hugeStart = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { start: '99999999999999999999', limit: 1 },
      });

      expect(hugeStart.statusCode).toBe(400);
      expect(hugeStart.body.error.name).toBe('PaginationError');
    });

    test('Returns an empty page for a large offset within range', async () => {
      const res = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: { page: 100000, pageSize: 100000 },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toEqual([]);
      expect(res.body.pagination).toMatchObject({ page: 100000, pageSize: 100000 });
    });
  });

  describe('update', () => {
    test('Return 404 when folder does not exist', async () => {
      const res = await rq({
        method: 'PUT',
        url: '/upload/folders/99999',
        body: {
          name: 'new name',
        },
      });

      expect(res.status).toBe(404);
    });

    test('Return 404 when moving a folder that does not exist', async () => {
      const destination = await createFolder('folder-404-destination', null);
      data.folders.push(destination);

      const res = await rq({
        method: 'PUT',
        url: '/upload/folders/99999',
        body: {
          parent: destination.id,
        },
      });

      expect(res.status).toBe(404);
    });

    test('Rename a folder', async () => {
      const folder = await createFolder('folder-name', null);

      const res = await rq({
        method: 'PUT',
        url: `/upload/folders/${folder.id}`,
        body: {
          name: 'new name folder',
        },
      });

      expect(res.body.data).toMatchObject({
        name: 'new name folder',
        path: folder.path,
      });
      data.folders.push(res.body.data);
    });

    test('Cannot move and rename a folder if duplicated', async () => {
      const folder0 = await createFolder('folder-a-0', null);
      const folder1 = await createFolder('folder-a-1', null);
      const folder00 = await createFolder('folder-a-00', folder0.id);
      data.folders.push(folder0, folder1, folder00);

      const res = await rq({
        method: 'PUT',
        url: `/upload/folders/${folder1.id}`,
        body: {
          name: 'folder-a-00',
          parent: folder0.id,
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('A folder with this name already exists');
    });

    test('Cannot move a folder if duplicated', async () => {
      const folder0 = await createFolder('folder-b-0', null);
      const folder1 = await createFolder('folder-b-samename', null);
      await createFolder('folder-b-samename', folder0.id);
      data.folders.push(folder0, folder1);

      const res = await rq({
        method: 'PUT',
        url: `/upload/folders/${folder1.id}`,
        body: {
          parent: folder0.id,
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('A folder with this name already exists');
    });

    test('Cannot move a folder to a folder that does not exist', async () => {
      const folder = await createFolder('folder-c-0', null);
      data.folders.push(folder);

      const res = await rq({
        method: 'PUT',
        url: `/upload/folders/${folder.id}`,
        body: {
          parent: 9999,
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('parent folder does not exist');
    });

    test('Cannot move a folder to a folder deleted after the request was validated', async () => {
      const destination = await createFolder('folder-c-1', null);
      const folder = await createFolder('folder-c-2', null);
      data.folders.push(folder);

      const { res, deleteRes } = await deleteFolderOnceValidated(destination.id, () =>
        rq({
          method: 'PUT',
          url: `/upload/folders/${folder.id}`,
          body: { parent: destination.id },
        })
      );

      expect(deleteRes?.status).toBe(200);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ValidationError',
        message: 'parent folder does not exist',
      });

      const { body: folderAfter } = await rq({
        method: 'GET',
        url: `/upload/folders/${folder.id}`,
        qs: { populate: 'parent' },
      });
      expect(folderAfter.data).toMatchObject({ parent: null, path: folder.path });
    });

    test('Deleting the destination of a move in progress waits for the move to commit', async () => {
      const destination = await createFolder('folder-c-3', null);
      const folder = await createFolder('folder-c-4', null);
      data.folders.push(destination, folder);

      const { res, pauseResult } = await pauseMoveAfterDestinationLookup(
        () =>
          rq({
            method: 'PUT',
            url: `/upload/folders/${folder.id}`,
            body: { parent: destination.id },
          }),
        async () => {
          let isSettled = false;
          const deletion = (async () => {
            try {
              return await rq({
                method: 'POST',
                url: '/upload/actions/bulk-delete',
                body: { folderIds: [destination.id] },
              });
            } finally {
              isSettled = true;
            }
          })();
          // Without the lock on the destination, the delete commits within this window and the
          // move fails on the parent link's foreign key (Postgres, MySQL). SQLite serializes
          // writers, so there the delete waits either way.
          await wait(1000);
          return { deletion, isSettledDuringMove: isSettled };
        }
      );

      expect(pauseResult?.isSettledDuringMove).toBe(false);
      expect((await pauseResult?.deletion)?.status).toBe(200);
      // The move commits before the delete resumes. On MySQL the delete then sees the moved folder
      // under the destination and removes it too, so the rename that follows the commit can find
      // nothing (404). Either way, the move no longer fails on the parent link (500).
      expect([200, 404]).toContain(res.status);
    });

    test.skipIf(isSqlite)(
      'Creating a folder inside the destination of a move in progress does not wait for the move',
      async () => {
        const destination = await createFolder('folder-c-5', null);
        const folder = await createFolder('folder-c-6', null);
        data.folders.push(destination);

        const { res, pauseResult } = await pauseMoveAfterDestinationLookup(
          () =>
            rq({
              method: 'PUT',
              url: `/upload/folders/${folder.id}`,
              body: { parent: destination.id },
            }),
          async () => {
            const creation = Promise.resolve(
              rq({
                method: 'POST',
                url: '/upload/folders',
                body: { name: 'folder-c-7', parent: destination.id },
              })
            );
            // An exclusive lock on the destination would hold the creation until the move commits.
            const settled = await Promise.race([
              creation.then(() => true),
              wait(5000).then(() => false),
            ]);
            return { creation, isSettledDuringMove: settled };
          }
        );

        expect(res.status).toBe(200);
        expect(pauseResult?.isSettledDuringMove).toBe(true);
        expect((await pauseResult?.creation)?.status).toBe(201);
      }
    );

    test('Cannot move a folder inside itself (0 level)', async () => {
      const folder = await createFolder('folder-d-0', null);
      data.folders.push(folder);

      const res = await rq({
        method: 'PUT',
        url: `/upload/folders/${folder.id}`,
        body: {
          parent: folder.id,
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('folder cannot be moved inside itself');
    });

    test('Cannot move a folder inside itself (1 level)', async () => {
      const folder0 = await createFolder('folder-e-0', null);
      const folder00 = await createFolder('folder-e-00', folder0.id);
      data.folders.push(folder0, folder00);

      const res = await rq({
        method: 'PUT',
        url: `/upload/folders/${folder0.id}`,
        body: {
          parent: folder00.id,
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('folder cannot be moved inside itself');
    });

    test('Cannot move a folder inside itself (2 levels)', async () => {
      const folder0 = await createFolder('folder-f-0', null);
      const folder00 = await createFolder('folder-f-00', folder0.id);
      const folder000 = await createFolder('folder-f-000', folder00.id);
      data.folders.push(folder0, folder00, folder000);

      const res = await rq({
        method: 'PUT',
        url: `/upload/folders/${folder0.id}`,
        body: {
          parent: folder000.id,
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('folder cannot be moved inside itself');
    });

    test('Move a folder inside another folder', async () => {
      const folder0 = await createFolder('folder-0', null);
      const folder00 = await createFolder('folder-00', folder0.id);
      const folder01 = await createFolder('folder-01', folder0.id);
      const folder02 = await createFolder('folder-02', folder0.id);
      const folder000 = await createFolder('folder-000', folder00.id);
      const file000 = await createAFile(folder000.id);
      const file02 = await createAFile(folder02.id);

      // moving folder00 in folder01
      const res = await rq({
        method: 'PUT',
        url: `/upload/folders/${folder00.id}`,
        body: {
          name: 'folder-00-new',
          parent: folder01.id,
        },
      });

      expect(res.body.data).toMatchObject({
        name: 'folder-00-new',
        path: `${folder01.path}/${folder00.pathId}`,
      });

      const resFolders = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: {
          filters: {
            id: {
              $in: [folder0, folder00, folder01, folder02, folder000].map((folder) => folder?.id),
            },
          },
          sort: 'id:asc',
          populate: { parent: '*' },
        },
      });

      expect(resFolders.body.data[0]).toMatchObject({ path: folder0.path, parent: null });
      expect(resFolders.body.data[1]).toMatchObject({
        path: `${folder01.path}/${folder00.pathId}`,
        parent: { id: folder01.id },
      });
      expect(resFolders.body.data[2]).toMatchObject({
        path: folder01.path,
        parent: { id: folder0.id },
      });
      expect(resFolders.body.data[3]).toMatchObject({
        path: folder02.path,
        parent: { id: folder0.id },
      });
      expect(resFolders.body.data[4]).toMatchObject({
        path: `${folder01.path}/${folder00.pathId}/${folder000.pathId}`,
        parent: { id: folder00.id },
      });

      const resFiles = await rq({
        method: 'GET',
        url: '/upload/files',
        qs: {
          filters: { id: { $in: [file000.id, file02.id] } },
          sort: 'id:asc',
        },
      });

      expect(resFiles.body.results[0]).toMatchObject({
        folderPath: `${folder01.path}/${folder00.pathId}/${folder000.pathId}`,
      });
      expect(resFiles.body.results[1]).toMatchObject({ folderPath: file02.folderPath });

      data.folders.push(...resFolders.body.data);
    });

    test('Move a folder whose descendant pathId starts with its own pathId', async () => {
      const destination = await createFolder('prefix-destination', null);
      const moved = await createFolder('prefix-moved', null);

      // The next pathId is max + 1, so this makes the child's pathId start with the moved folder's
      const pad = await createFolder('prefix-pad', destination.id);
      await queryDb(ctx.server, 'plugin::upload.folder', 'update', {
        where: { id: pad.id },
        data: { pathId: moved.pathId * 10 - 1 },
      });

      const child = await createFolder('prefix-child', moved.id);
      const grandchild = await createFolder('prefix-grandchild', child.id);
      const file = await createAFile(child.id);

      expect(child.pathId).toBe(moved.pathId * 10);

      const res = await rq({
        method: 'PUT',
        url: `/upload/folders/${moved.id}`,
        body: { name: moved.name, parent: destination.id },
      });

      expect(res.status).toBe(200);

      const movedPath = `${destination.path}/${moved.pathId}`;
      const resFolders = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: {
          filters: { id: { $in: [moved.id, child.id, grandchild.id] } },
          sort: 'id:asc',
        },
      });

      expect(resFolders.body.data.map((folder: Folder) => folder.path)).toEqual([
        movedPath,
        `${movedPath}/${child.pathId}`,
        `${movedPath}/${child.pathId}/${grandchild.pathId}`,
      ]);

      const resFile = await rq({ method: 'GET', url: `/upload/files/${file.id}` });

      expect(resFile.body.folderPath).toBe(`${movedPath}/${child.pathId}`);

      data.folders.push(destination);
    });

    test('Return 404 when moving a folder that does not exist', async () => {
      const res = await rq({
        method: 'PUT',
        url: '/upload/folders/99999',
        body: { name: 'new name', parent: null },
      });

      expect(res.status).toBe(404);
    });

    test('Move a folder to root level', async () => {
      const folder0 = await createFolder('folder-test-0', null);
      const folder00 = await createFolder('folder-test-00', folder0.id);
      const folder02 = await createFolder('folder-test-02', folder0.id);
      const folder000 = await createFolder('folder-test-000', folder00.id);
      const file000 = await createAFile(folder000.id);
      const file02 = await createAFile(folder02.id);

      // moving folder00 in folder01
      const res = await rq({
        method: 'PUT',
        url: `/upload/folders/${folder00.id}`,
        body: {
          name: 'folder-test-00-new',
          parent: null,
        },
      });

      expect(res.body.data).toMatchObject({
        name: 'folder-test-00-new',
        path: `/${folder00.pathId}`,
      });

      const resFolders = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: {
          filters: {
            id: { $in: [folder0, folder00, folder02, folder000].map((folder) => folder?.id) },
          },
          sort: 'id:asc',
          populate: { parent: '*' },
        },
      });

      expect(resFolders.body.data[0]).toMatchObject({ path: folder0.path, parent: null });
      expect(resFolders.body.data[1]).toMatchObject({
        path: `/${folder00.pathId}`,
        parent: null,
      });
      expect(resFolders.body.data[2]).toMatchObject({
        path: folder02.path,
        parent: { id: folder0.id },
      });
      expect(resFolders.body.data[3]).toMatchObject({
        path: `/${folder00.pathId}/${folder000.pathId}`,
        parent: { id: folder00.id },
      });

      const resFiles = await rq({
        method: 'GET',
        url: '/upload/files',
        qs: {
          filters: { id: { $in: [file000.id, file02.id] } },
          sort: 'id:asc',
        },
      });

      expect(resFiles.body.results[0]).toMatchObject({
        folderPath: `/${folder00.pathId}/${folder000.pathId}`,
      });
      expect(resFiles.body.results[1]).toMatchObject({ folderPath: file02.folderPath });

      data.folders.push(...resFolders.body.data);
    });
  });
});
