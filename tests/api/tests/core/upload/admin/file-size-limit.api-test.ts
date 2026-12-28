import type { Data } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { scaffoldContentType, scaffoldPlugin, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createContentAPIClient,
  setupApp,
  SUPER_ADMIN,
  type TestApp,
} from '../../../helpers';
import { asRq, fixture, type Rq } from '../utils/upload-files';

let ctx: TestApp;
let rq: Rq;
let contentAPIRq: Rq;

const smallFile = () => fixture('rec.jpg');
const largeFile = () => fixture('strapi.png');

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-file-size-limit',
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
      scaffoldPlugin(app, 'upload', { config: { sizeLimit: 1000 } });
    },
    seed: {
      adminUsers: [SUPER_ADMIN],
      apiTokens: [{ name: 'full-access', type: 'full-access' }],
    },
  });
  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  contentAPIRq = asRq(
    createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey })
  );
});

afterAll(stopAllServers);

describe('Upload', () => {
  describe('Create', () => {
    test('Rejects when file is bigger than the size limit', async () => {
      // Upload file bigger than 1kb
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: { files: largeFile() },
      });
      expect(res.statusCode).toBe(413);
    });

    test('Can upload a file smaller than the size Limit', async () => {
      // Upload file smaller than 1kb
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: { files: smallFile() },
      });

      expect(res.statusCode).toBe(201);
    });
  });

  describe('Replace', () => {
    // Every replace entry point funnels through uploadService.replace(), which used
    // to skip the size check entirely — only the create paths were guarded.
    let fileId: Data.ID;

    beforeEach(async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: { files: smallFile() },
      });

      expect(res.statusCode).toBe(201);
      fileId = res.body[0].id;
    });

    describe('POST /upload/files/:id/replace', () => {
      test('Rejects when the replacement file is bigger than the size limit', async () => {
        const res = await rq({
          method: 'POST',
          url: `/upload/files/${fileId}/replace`,
          formData: { files: largeFile() },
        });

        expect(res.statusCode).toBe(413);
      });

      test('Can replace with a file smaller than the size limit', async () => {
        const res = await rq({
          method: 'POST',
          url: `/upload/files/${fileId}/replace`,
          formData: { files: smallFile() },
        });

        expect(res.statusCode).toBe(200);
      });
    });

    describe('POST /upload?id=<id>', () => {
      test('Rejects when the replacement file is bigger than the size limit', async () => {
        const res = await rq({
          method: 'POST',
          url: `/upload?id=${fileId}`,
          formData: { files: largeFile() },
        });

        expect(res.statusCode).toBe(413);
      });

      test('Can replace with a file smaller than the size limit', async () => {
        const res = await rq({
          method: 'POST',
          url: `/upload?id=${fileId}`,
          formData: { files: smallFile() },
        });

        expect(res.statusCode).toBe(200);
      });
    });

    describe('POST /api/upload?id=<id> (content API)', () => {
      test('Rejects when the replacement file is bigger than the size limit', async () => {
        const res = await contentAPIRq({
          method: 'POST',
          url: `/upload?id=${fileId}`,
          formData: { files: largeFile() },
        });

        expect(res.statusCode).toBe(413);
      });

      test('Can replace with a file smaller than the size limit', async () => {
        const res = await contentAPIRq({
          method: 'POST',
          url: `/upload?id=${fileId}`,
          formData: { files: smallFile() },
        });

        expect(res.statusCode).toBe(200);
      });
    });
  });
});
