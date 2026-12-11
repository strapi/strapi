import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, createContentAPIClient, setupApp, SUPER_ADMIN } from '../../../helpers';
import { asRq, fixture, type Rq } from '../utils/upload-files';

const DOG_UID: UID.ContentType = 'api::dog.dog';

interface UploadedFile {
  folder: { id: Data.ID; pathId: number };
}

const data: { dogs: Array<{ id: Data.ID }> } = {
  dogs: [],
};
let rq: Rq;
let rqAdmin: Rq;
let uploadFolder: { id: Data.ID };

describe('Uploads folder', () => {
  beforeAll(async () => {
    const ctx = await setupApp({
      name: 'upload-automatic-folder',
      scaffold(app) {
        scaffoldContentType(app, {
          displayName: 'Dog',
          singularName: 'dog',
          pluralName: 'dogs',
          attributes: {
            pic: {
              type: 'media',
            },
          },
        });
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
        entries: [{ uid: DOG_UID, data: {} }],
        apiTokens: [{ name: 'full-access', type: 'full-access' }],
      },
    });
    rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));
    rqAdmin = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    data.dogs.push(...ctx.seeded.entries);
  });

  afterAll(stopAllServers);

  describe('Regular upload', () => {
    test('Uploaded file goes into a specific folder', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: fixture('rec.jpg'),
        },
      });

      expect(res.statusCode).toBe(201);

      const { body: file } = await rqAdmin({
        method: 'GET',
        url: `/upload/files/${res.body[0].id}`,
      });

      expect(file).toMatchObject({
        folder: {
          name: 'API Uploads',
          pathId: expect.any(Number),
        },
        folderPath: `/${file.folder.pathId}`,
      });

      uploadFolder = file.folder;
    });

    test('Uploads folder is recreated if deleted', async () => {
      const deleteRes = await rqAdmin({
        method: 'POST',
        url: '/upload/actions/bulk-delete',
        body: {
          folderIds: [uploadFolder.id],
        },
      });
      expect(deleteRes.statusCode).toBe(200);
      expect(deleteRes.body.data.folders).toMatchObject([{ id: uploadFolder.id }]);

      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: fixture('rec.jpg'),
        },
      });

      expect(res.statusCode).toBe(201);

      const { body: file } = await rqAdmin({
        method: 'GET',
        url: `/upload/files/${res.body[0].id}`,
      });

      expect(file).toMatchObject({
        folder: {
          name: 'API Uploads',
          pathId: expect.any(Number),
        },
        folderPath: `/${file.folder.pathId}`,
      });

      uploadFolder = file.folder;
    });

    test('Uploads folder is recreated if deleted (handle duplicates)', async () => {
      const deleteRes = await rqAdmin({
        method: 'POST',
        url: '/upload/actions/bulk-delete',
        body: {
          folderIds: [uploadFolder.id],
        },
      });
      expect(deleteRes.statusCode).toBe(200);
      expect(deleteRes.body.data.folders).toMatchObject([{ id: uploadFolder.id }]);

      const createRes = await rqAdmin({
        method: 'POST',
        url: '/upload/folders',
        body: {
          name: 'API Uploads',
          parent: null,
        },
      });
      expect(createRes.statusCode).toBe(201);

      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: fixture('rec.jpg'),
        },
      });

      expect(res.statusCode).toBe(201);

      const { body: file } = await rqAdmin({
        method: 'GET',
        url: `/upload/files/${res.body[0].id}`,
      });

      expect(file).toMatchObject({
        folder: {
          name: 'API Uploads (1)',
          pathId: expect.any(Number),
        },
        folderPath: `/${file.folder.pathId}`,
      });

      uploadFolder = file.folder;
    });
  });

  describe('Attach to an entity', () => {
    test('Uploaded file goes into a specific folder', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          data: '{}',
          files: fixture('rec.jpg'),
          refId: data.dogs[0].id,
          ref: 'api::dog.dog',
          field: 'pic',
        },
      });

      expect(res.statusCode).toBe(201);

      const { body: file } = await rqAdmin({
        method: 'GET',
        url: `/upload/files/${res.body[0].id}`,
      });

      expect(file).toMatchObject({
        folder: {
          name: 'API Uploads (1)',
          pathId: expect.any(Number),
        },
        folderPath: `/${file.folder.pathId}`,
      });

      uploadFolder = file.folder;
    });

    test('Uploads folder is recreated if deleted', async () => {
      const deleteRes = await rqAdmin({
        method: 'POST',
        url: '/upload/actions/bulk-delete',
        body: {
          folderIds: [uploadFolder.id],
        },
      });
      expect(deleteRes.statusCode).toBe(200);
      expect(deleteRes.body.data.folders).toMatchObject([{ id: uploadFolder.id }]);

      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          data: '{}',
          files: fixture('rec.jpg'),
          refId: data.dogs[0].id,
          ref: 'api::dog.dog',
          field: 'pic',
        },
      });

      expect(res.statusCode).toBe(201);

      const { body: file } = await rqAdmin({
        method: 'GET',
        url: `/upload/files/${res.body[0].id}`,
      });

      expect(file).toMatchObject({
        folder: {
          name: 'API Uploads (1)',
          pathId: expect.any(Number),
        },
        folderPath: `/${file.folder.pathId}`,
      });

      uploadFolder = file.folder;
    });

    test('Uploads folder is recreated if deleted (handle duplicates)', async () => {
      const deleteRes = await rqAdmin({
        method: 'POST',
        url: '/upload/actions/bulk-delete',
        body: {
          folderIds: [uploadFolder.id],
        },
      });
      expect(deleteRes.statusCode).toBe(200);
      expect(deleteRes.body.data.folders).toMatchObject([{ id: uploadFolder.id }]);

      const createRes = await rqAdmin({
        method: 'POST',
        url: '/upload/folders',
        body: {
          name: 'API Uploads (1)',
          parent: null,
        },
      });
      expect(createRes.statusCode).toBe(201);

      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: fixture('rec.jpg'),
          refId: data.dogs[0].id,
          ref: 'api::dog.dog',
          field: 'pic',
        },
      });

      expect(res.statusCode).toBe(201);

      const { body: file } = await rqAdmin({
        method: 'GET',
        url: `/upload/files/${res.body[0].id}`,
      });

      expect(file).toMatchObject({
        folder: {
          name: 'API Uploads (2)',
          pathId: expect.any(Number),
        },
        folderPath: `/${file.folder.pathId}`,
      });

      uploadFolder = file.folder;
    });
  });

  describe('Upload with multiple files', () => {
    test('Uploaded files go into a specific folder', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: [fixture('rec.jpg'), fixture('strapi.jpg')],
        },
      });

      expect(res.statusCode).toBe(201);

      const {
        body: { results: files },
      } = await rqAdmin({
        method: 'GET',
        url: '/upload/files',
        qs: {
          filters: {
            id: {
              $in: res.body.map(({ id }: { id: Data.ID }) => id),
            },
          },
          populate: '*',
        },
      });

      files.forEach((file: UploadedFile) =>
        expect(file).toMatchObject({
          folder: {
            // name string with format API Uploads (n)
            name: expect.stringMatching(/^API Uploads \(\d+\)$/),
            pathId: expect.any(Number),
          },
          folderPath: `/${file.folder.pathId}`,
        })
      );

      expect(files.every((file: UploadedFile) => file.folder.id === files[0].folder.id)).toBe(true);

      uploadFolder = files[0].folder;
    });

    test('Uploaded files with fileInfo', async () => {
      const fileInfo = [
        {
          name: 'file1',
          alternativeText: 'file1',
          caption: 'file1',
        },
        {
          name: 'file2',
          alternativeText: 'file2',
          caption: 'file2',
        },
      ].sort((a, b) => a.name.localeCompare(b.name));

      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: [fixture('rec.jpg'), fixture('strapi.jpg')],
          fileInfo: fileInfo.map((info) => JSON.stringify(info)),
        },
      });

      expect(res.statusCode).toBe(201);

      const {
        body: { results: files },
      } = await rqAdmin({
        method: 'GET',
        url: '/upload/files',
        qs: {
          filters: {
            id: {
              $in: res.body.map(({ id }: { id: Data.ID }) => id),
            },
          },
          populate: '*',
          // sort the same as fileInfo so that the loop below matches regardless of order
          sort: ['name:asc'],
        },
      });

      files.forEach((file: UploadedFile, index: number) =>
        expect(file).toMatchObject({
          ...fileInfo[index],
          folder: {
            name: expect.stringMatching(/^API Uploads \(\d+\)$/),
            pathId: expect.any(Number),
          },
          folderPath: `/${file.folder.pathId}`,
        })
      );

      expect(files.every((file: UploadedFile) => file.folder.id === files[0].folder.id)).toBe(true);

      uploadFolder = files[0].folder;
    });

    test('Uploads folder is recreated if deleted', async () => {
      const deleteRes = await rqAdmin({
        method: 'POST',
        url: '/upload/actions/bulk-delete',
        body: {
          folderIds: [uploadFolder.id],
        },
      });
      expect(deleteRes.statusCode).toBe(200);
      expect(deleteRes.body.data.folders).toMatchObject([{ id: uploadFolder.id }]);

      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: [fixture('rec.jpg'), fixture('strapi.jpg')],
        },
      });

      expect(res.statusCode).toBe(201);

      const {
        body: { results: files },
      } = await rqAdmin({
        method: 'GET',
        url: '/upload/files',
        qs: {
          filters: {
            id: {
              $in: res.body.map(({ id }: { id: Data.ID }) => id),
            },
          },
          populate: '*',
        },
      });

      files.forEach((file: UploadedFile) => {
        expect(file).toMatchObject({
          folder: {
            name: expect.stringMatching(/^API Uploads \(\d+\)$/),
            pathId: expect.any(Number),
          },
          folderPath: `/${file.folder.pathId}`,
        });
      });

      expect(files.every((file: UploadedFile) => file.folder.id === files[0].folder.id)).toBe(true);

      uploadFolder = files[0].folder;
    });

    test('Uploads folder is recreated if deleted (handle duplicates)', async () => {
      const deleteRes = await rqAdmin({
        method: 'POST',
        url: '/upload/actions/bulk-delete',
        body: {
          folderIds: [uploadFolder.id],
        },
      });
      expect(deleteRes.statusCode).toBe(200);
      expect(deleteRes.body.data.folders).toMatchObject([{ id: uploadFolder.id }]);

      const createRes = await rqAdmin({
        method: 'POST',
        url: '/upload/folders',
        body: {
          name: 'API Uploads (3)',
          parent: null,
        },
      });
      expect(createRes.statusCode).toBe(201);

      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: [fixture('rec.jpg'), fixture('strapi.jpg')],
        },
      });

      expect(res.statusCode).toBe(201);

      const {
        body: { results: files },
      } = await rqAdmin({
        method: 'GET',
        url: '/upload/files',
        qs: {
          filters: {
            id: {
              $in: res.body.map(({ id }: { id: Data.ID }) => id),
            },
          },
          populate: '*',
        },
      });

      files.forEach((file: UploadedFile) => {
        expect(file).toMatchObject({
          folder: {
            name: expect.stringMatching(/^API Uploads \(\d+\)$/),
            pathId: expect.any(Number),
          },
          folderPath: `/${file.folder.pathId}`,
        });
      });

      expect(files.every((file: UploadedFile) => file.folder.id === files[0].folder.id)).toBe(true);

      uploadFolder = files[0].folder;
    });
  });
});
