import fs from 'node:fs';
import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, fixture, type FormFile, type Rq } from '../utils/upload-files';

const UPLOAD_READER_ROLE = 'upload-reader';

const readers = [
  { firstname: 'reader1', lastname: 'reader1', email: 'reader1@strapi.io', password: 'Reader1' },
  { firstname: 'reader2', lastname: 'reader2', email: 'reader2@strapi.io', password: 'Reader2' },
];

let ctx: TestApp;
let rq: Rq;

const setConfig = (configPath: string, value: unknown) =>
  runInServer(ctx.server, 'file', 'setConfig', { path: configPath, value });

const uploadFile = async (request: Rq, file: FormFile = fixture('rec.jpg')) => {
  const res = await request({
    method: 'POST',
    url: '/upload',
    formData: { files: file },
  });
  return res;
};

const getFiles = async (request: Rq) => {
  const res = await request({ method: 'GET', url: '/upload/files' });
  return res;
};

const download = async (url: string) => {
  const res = await fetch(`${ctx.server.url}${url}`);
  return { statusCode: res.status, body: Buffer.from(await res.arrayBuffer()) };
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-file',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'dog',
        pluralName: 'dogs',
        displayName: 'Dog',
        attributes: {
          profilePicture: {
            type: 'media',
          },
        },
      });
      scaffoldServerScript(app, path.join(__dirname, 'server/file.js'));
    },
    seed: {
      adminRoles: [
        {
          name: 'UploadReader',
          code: UPLOAD_READER_ROLE,
          description: 'Can only see files created by same role as creator',
          // Add permissions to the role with conditions
          // This is important in order to dynamically add filters with sensitive fields to the final query
          permissions: [
            {
              action: 'plugin::upload.read',
              subject: null,
              conditions: ['admin::has-same-role-as-creator'],
              properties: {},
            },
            {
              action: 'plugin::upload.assets.create',
              subject: null,
              conditions: ['admin::has-same-role-as-creator'],
              properties: {},
            },
            {
              action: 'plugin::upload.assets.update',
              subject: null,
              conditions: ['admin::has-same-role-as-creator'],
              properties: {},
            },
          ],
        },
      ],
      // TODO: We create 2 users in order to be able to test the condition itself (same role as creator)
      adminUsers: [
        SUPER_ADMIN,
        ...readers.map((reader) => ({ ...reader, roles: [UPLOAD_READER_ROLE] })),
      ],
    },
  });
  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
});

afterAll(stopAllServers);

describe('Upload', () => {
  describe('Create', () => {
    test('Rejects when no files are provided', async () => {
      const res = await rq({ method: 'POST', url: '/upload', formData: {} });
      expect(res.statusCode).toBe(400);
    });

    test('Can upload a file', async () => {
      const res = await uploadFile(rq);
      expect(res.statusCode).toBe(201);
    });
  });

  describe('Read', () => {
    let u1Req: Rq;

    beforeAll(async () => {
      // Users' requests
      u1Req = asRq(
        await createAdminClient(ctx.server, { email: 'reader1@strapi.io', password: 'Reader1' })
      );
    });

    test('GET /upload/files => Find files', async () => {
      const res = await getFiles(rq);

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        results: expect.arrayContaining([
          expect.objectContaining({
            id: expect.anything(),
            url: expect.any(String),
          }),
        ]),
        pagination: {
          page: expect.any(Number),
          pageSize: expect.any(Number),
          pageCount: expect.any(Number),
          total: expect.any(Number),
        },
      });
      res.body.results.forEach((file: { folder?: unknown }) => expect(file.folder).toBeDefined());
    });

    test(`Using custom conditions don't trigger validation errors for dynamically added fields`, async () => {
      const res = await u1Req({ method: 'GET', url: '/upload/files' });

      // The request succeed, no validation error
      expect(res.statusCode).toBe(200);

      // No data is returned, the condition is successfully applied (u1 did not upload any file)
      expect(res.body).toEqual({
        results: [],
        pagination: {
          page: expect.any(Number),
          pageSize: expect.any(Number),
          pageCount: expect.any(Number),
          total: expect.any(Number),
        },
      });
    });
  });

  describe('File restriction', () => {
    afterEach(async () => {
      // Reset config after each test
      await setConfig('plugin::upload.security', {});
    });

    describe('uploadFiles endpoint', () => {
      test('Rejects file when MIME type is in denied list', async () => {
        await setConfig('plugin::upload.security', { deniedTypes: ['image/*'] });
        const res = await rq({
          method: 'POST',
          url: '/upload',
          formData: { files: fixture('rec.jpg') },
        });

        // Should be rejected due to security configuration
        expect(res.statusCode).toBe(400);
        expect(res.body.error).toBeDefined();
        // MIME detection may fail in test environment, so check for either error
        expect(res.body.error.message).toMatch(/image\/jpeg|Cannot verify file type/);
      });

      test('Rejects file when not in allowed types list', async () => {
        await setConfig('plugin::upload.security', { allowedTypes: ['application/pdf'] });
        const res = await rq({
          method: 'POST',
          url: '/upload',
          formData: { files: fixture('rec.jpg') },
        });

        // Should be rejected because it's not a PDF
        expect(res.statusCode).toBe(400);
        expect(res.body.error).toBeDefined();
      });

      test('Accepts file when no restrictions are configured', async () => {
        // No security config - should accept any file
        const res = await rq({
          method: 'POST',
          url: '/upload',
          formData: { files: fixture('rec.jpg') },
        });

        expect(res.statusCode).toBe(201);
        expect(res.body).toHaveLength(1);
        expect(res.body[0].mime).toBe('image/jpeg');
      });

      test('Rejects multiple files when they do not match allowed types', async () => {
        await setConfig('plugin::upload.security', { allowedTypes: ['application/pdf'] });
        const res = await rq({
          method: 'POST',
          url: '/upload',
          formData: {
            files: [fixture('rec.jpg'), fixture('rec.jpg')],
          },
        });

        // When all files are rejected, should return 400
        expect(res.statusCode).toBe(400);
        expect(res.body.error).toBeDefined();
      });
    });

    describe('replaceFile endpoint', () => {
      let fileToReplace: { id: Data.ID };

      beforeEach(async () => {
        // Upload an initial file to replace (without restrictions)
        const uploadRes = await rq({
          method: 'POST',
          url: '/upload',
          formData: { files: fixture('rec.jpg') },
        });
        expect(uploadRes.statusCode).toBe(201);
        fileToReplace = uploadRes.body[0];
      });

      afterEach(async () => {
        // Clean up uploaded files
        if (fileToReplace) {
          await rq({ method: 'DELETE', url: `/upload/files/${fileToReplace.id}` });
        }
      });

      test('Rejects replacement file when MIME type is in denied list', async () => {
        await setConfig('plugin::upload.security', { deniedTypes: ['image/*'] });
        const res = await rq({
          method: 'POST',
          url: `/upload?id=${fileToReplace.id}`,
          formData: { files: fixture('rec.jpg') },
        });

        // Should be rejected due to security configuration
        expect(res.statusCode).toBe(400);
        expect(res.body.error).toBeDefined();
      });

      test('Accepts replacement file when no restrictions are configured', async () => {
        // No security config - should accept replacement
        const res = await rq({
          method: 'POST',
          url: `/upload?id=${fileToReplace.id}`,
          formData: { files: fixture('rec.jpg') },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body.mime).toBe('image/jpeg');
      });

      test('Accepts replacement file submitted as a single-element files array', async () => {
        const replacementPath = fixture('rec.pdf').path;

        const res = await rq({
          method: 'POST',
          url: `/upload?id=${fileToReplace.id}`,
          formData: {
            files: [
              {
                path: replacementPath,
                filename: 'rec.pdf',
                contentType: 'application/pdf',
              },
            ],
            fileInfo: JSON.stringify({ name: 'rec.pdf' }),
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({
          id: fileToReplace.id,
          name: 'rec.pdf',
          mime: 'application/pdf',
        });

        const { body: file } = await rq({
          method: 'GET',
          url: `/upload/files/${fileToReplace.id}`,
        });

        expect(file).toMatchObject({
          id: fileToReplace.id,
          name: 'rec.pdf',
          mime: 'application/pdf',
          provider: 'local',
          url: expect.any(String),
        });

        const downloadRes = await download(file.url);

        expect(downloadRes.statusCode).toBe(200);
        expect(downloadRes.body).toEqual(fs.readFileSync(replacementPath));
      });
    });
  });
});
