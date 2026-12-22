import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, fixture, type Rq, type RqResponse } from '../utils/upload-files';

let ctx: TestApp;
let rq: Rq;
let adminToken: string | undefined;
const data: { folders: Array<{ id: Data.ID; path: string }>; files: Array<{ id: Data.ID }> } = {
  folders: [],
  files: [],
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-file-folder',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/folder-races.js'));
    },
  });
});

afterAll(stopAllServers);

describe('File', () => {
  beforeAll(async () => {
    const admin = await createAdminClient(ctx.server, SUPER_ADMIN);
    rq = asRq(admin);
    adminToken = admin.token;

    // create 2 folders
    for (let i = 1; i <= 2; i += 1) {
      const folderRes = await rq({
        method: 'POST',
        url: '/upload/folders',
        body: { name: `my folder ${i}` },
      });
      expect(folderRes.statusCode).toBe(201);
      data.folders.push(folderRes.body.data);
    }
  });

  describe('create', () => {
    test('Can create a file at root level', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: fixture('rec.jpg'),
        },
      });

      expect(res.statusCode).toBe(201);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(1);

      const { body: file } = await rq({
        method: 'GET',
        url: `/upload/files/${res.body[0].id}`,
      });

      expect(file).toMatchObject({
        id: expect.anything(),
        name: 'rec.jpg',
        ext: '.jpg',
        mime: 'image/jpeg',
        hash: expect.any(String),
        size: expect.any(Number),
        width: expect.any(Number),
        height: expect.any(Number),
        url: expect.any(String),
        provider: 'local',
        folder: null,
        folderPath: '/',
      });

      data.files.push(file);
    });

    test('Can create a file inside a folder', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: fixture('rec.jpg'),
          fileInfo: JSON.stringify({
            folder: data.folders[0].id,
          }),
        },
      });

      expect(res.statusCode).toBe(201);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(1);

      const { body: file } = await rq({
        method: 'GET',
        url: `/upload/files/${res.body[0].id}`,
      });

      expect(file).toMatchObject({
        id: expect.anything(),
        name: 'rec.jpg',
        ext: '.jpg',
        mime: 'image/jpeg',
        hash: expect.any(String),
        size: expect.any(Number),
        width: expect.any(Number),
        height: expect.any(Number),
        url: expect.any(String),
        provider: 'local',
        folder: { id: data.folders[0].id },
        folderPath: data.folders[0].path,
      });

      data.files.push(file);
    });

    test("Cannot create a file inside a folder that doesn't exist", async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: fixture('rec.jpg'),
          fileInfo: JSON.stringify({
            folder: '1234', // id that doesn't exist
          }),
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('the folder does not exist');
    });

    test('Cannot create a file inside a folder deleted after the request was validated', async () => {
      const folderRes = await rq({
        method: 'POST',
        url: '/upload/folders',
        body: { name: 'folder deleted during upload' },
      });
      expect(folderRes.statusCode).toBe(201);
      const folder = folderRes.body.data;

      // Delete the folder (as another admin would) right after the request validation
      // has checked that it exists, so the upload service looks up a folder that is gone.
      await runInServer(ctx.server, 'folder-races', 'deleteFolderOnceValidated', {
        folderId: folder.id,
        url: ctx.server.url,
        token: adminToken,
      });

      let res: RqResponse;
      let deleteRes: { status: number } | null;
      try {
        res = await rq({
          method: 'POST',
          url: '/upload/files',
          formData: {
            files: fixture('rec.jpg'),
            fileInfo: JSON.stringify({ name: 'rec.jpg', folder: folder.id }),
          },
        });
      } finally {
        ({ deleteRes } = await runInServer<{ deleteRes: { status: number } | null }>(
          ctx.server,
          'folder-races',
          'stopDeletingFolder'
        ));
      }

      expect(deleteRes?.status).toBe(200);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ValidationError',
        message: 'the folder does not exist',
      });
    });
  });

  describe('Update info', () => {
    describe('Move a file from a folder to another folder', () => {
      test('when replacing the file', async () => {
        const res = await rq({
          method: 'POST',
          url: `/upload?id=${data.files[1].id}`,
          formData: {
            files: fixture('rec.pdf'),
            fileInfo: JSON.stringify({ folder: data.folders[1].id }),
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ id: data.files[1].id });

        const { body: file } = await rq({
          method: 'GET',
          url: `/upload/files/${res.body.id}`,
        });

        expect(file).toMatchObject({
          id: expect.anything(),
          name: 'rec.pdf',
          ext: '.jpg',
          mime: 'application/pdf',
          hash: expect.any(String),
          size: expect.any(Number),
          width: null,
          height: null,
          url: expect.any(String),
          provider: 'local',
          folder: { id: data.folders[1].id },
          folderPath: data.folders[1].path,
        });
        data.files[1] = file;
      });

      test('without replacing the file', async () => {
        const res = await rq({
          method: 'POST',
          url: `/upload?id=${data.files[1].id}`,
          formData: {
            fileInfo: JSON.stringify({ folder: data.folders[0].id }),
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ id: data.files[1].id });

        const { body: file } = await rq({
          method: 'GET',
          url: `/upload/files/${res.body.id}`,
        });

        expect(file).toMatchObject({
          id: expect.anything(),
          name: 'rec.pdf',
          ext: '.jpg',
          mime: 'application/pdf',
          hash: expect.any(String),
          size: expect.any(Number),
          width: null,
          height: null,
          url: expect.any(String),
          provider: 'local',
          folder: { id: data.folders[0].id },
          folderPath: data.folders[0].path,
        });
        data.files[1] = file;
      });
    });

    describe('Move a file from root level to a folder', () => {
      test('when replacing the file', async () => {
        const res = await rq({
          method: 'POST',
          url: `/upload?id=${data.files[0].id}`,
          formData: {
            files: fixture('rec.pdf'),
            fileInfo: JSON.stringify({ folder: data.folders[0].id }),
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ id: data.files[0].id });

        const { body: file } = await rq({
          method: 'GET',
          url: `/upload/files/${res.body.id}`,
        });

        expect(file).toMatchObject({
          id: expect.anything(),
          name: 'rec.pdf',
          ext: '.jpg',
          mime: 'application/pdf',
          hash: expect.any(String),
          size: expect.any(Number),
          width: null,
          height: null,
          url: expect.any(String),
          provider: 'local',
          folder: { id: data.folders[0].id },
          folderPath: data.folders[0].path,
        });
        data.files[0] = file;
      });

      test('without replacing the file', async () => {
        const res = await rq({
          method: 'POST',
          url: `/upload?id=${data.files[1].id}`,
          formData: {
            fileInfo: JSON.stringify({ folder: data.folders[1].id }),
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ id: data.files[1].id });

        const { body: file } = await rq({
          method: 'GET',
          url: `/upload/files/${res.body.id}`,
        });

        expect(file).toMatchObject({
          id: expect.anything(),
          name: 'rec.pdf',
          ext: '.jpg',
          mime: 'application/pdf',
          hash: expect.any(String),
          size: expect.any(Number),
          width: null,
          height: null,
          url: expect.any(String),
          provider: 'local',
          folder: { id: data.folders[1].id },
          folderPath: data.folders[1].path,
        });
        data.files[1] = file;
      });
    });

    describe('Move a file from folder to the root level', () => {
      test('when replacing the file', async () => {
        const res = await rq({
          method: 'POST',
          url: `/upload?id=${data.files[0].id}`,
          formData: {
            files: fixture('rec.jpg'),
            fileInfo: JSON.stringify({ folder: null }),
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ id: data.files[0].id });

        const { body: file } = await rq({
          method: 'GET',
          url: `/upload/files/${res.body.id}`,
        });

        expect(file).toMatchObject({
          id: expect.anything(),
          name: 'rec.jpg',
          ext: '.jpg',
          mime: 'image/jpeg',
          hash: expect.any(String),
          size: expect.any(Number),
          width: expect.any(Number),
          height: expect.any(Number),
          url: expect.any(String),
          provider: 'local',
          folder: null,
          folderPath: '/',
        });
        data.files[0] = file;
      });

      test('without replacing the file', async () => {
        const res = await rq({
          method: 'POST',
          url: `/upload?id=${data.files[1].id}`,
          formData: {
            fileInfo: JSON.stringify({ folder: null }),
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ id: data.files[1].id });

        const { body: file } = await rq({
          method: 'GET',
          url: `/upload/files/${res.body.id}`,
        });

        expect(file).toMatchObject({
          id: expect.anything(),
          name: 'rec.pdf',
          ext: '.jpg',
          mime: 'application/pdf',
          hash: expect.any(String),
          size: expect.any(Number),
          width: null,
          height: null,
          url: expect.any(String),
          provider: 'local',
          folder: null,
          folderPath: '/',
        });
        data.files[1] = file;
      });
    });

    describe("Cannot create a file inside a folder that doesn't exist", () => {
      test('when replacing the file', async () => {
        const res = await rq({
          method: 'POST',
          url: `/upload?id=${data.files[1].id}`,
          formData: {
            files: fixture('rec.jpg'),
            fileInfo: JSON.stringify({
              folder: '1234', // id that doesn't exist
            }),
          },
        });

        expect(res.status).toBe(400);
        expect(res.body.error.message).toBe('the folder does not exist');
      });

      test('whithout replacing the file', async () => {
        const res = await rq({
          method: 'POST',
          url: `/upload?id=${data.files[1].id}`,
          formData: {
            fileInfo: JSON.stringify({
              folder: '1234', // id that does not exist
            }),
          },
        });

        expect(res.status).toBe(400);
        expect(res.body.error.message).toBe('the folder does not exist');
      });
    });
  });
});
