import type { UID } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';

const ARTICLE_UID: UID.ContentType = 'api::article.article';

const localized = { i18n: { localized: true } };

let ctx: TestApp;
let rq: Client;

describe('i18n - fill-from-locale', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-fill-from-locale',
      scaffold(app) {
        scaffoldContentType(app, {
          singularName: 'article',
          displayName: 'Article',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes: {
            title: { type: 'string', pluginOptions: localized },
            content: { type: 'richtext', pluginOptions: localized },
          },
        });
      },
      seed: {
        locales: [
          { name: 'French', code: 'fr' },
          { name: 'Italian', code: 'it' },
        ],
        adminUsers: [SUPER_ADMIN],
      },
    });

    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  describe('GET /i18n/content-manager/get-fill-from-locale/api::article.article', () => {
    beforeEach(async () => {
      await queryDb(ctx.server, ARTICLE_UID, 'deleteMany', {});
    });

    test('returns 400 when required fields are missing', async () => {
      const res = await rq.get('/i18n/content-manager/get-fill-from-locale/api::article.article', {
        query: {
          documentId: 'doc-123',
          sourceLocale: 'en',
          targetLocale: 'fr',
          // missing collectionType
        },
      });

      expect(res.status).toBe(400);
    });

    test('returns 400 when collectionType is invalid', async () => {
      const res = await rq.get('/i18n/content-manager/get-fill-from-locale/api::article.article', {
        query: {
          documentId: 'doc-123',
          sourceLocale: 'en',
          targetLocale: 'fr',
          collectionType: 'invalid-type',
        },
      });

      expect(res.status).toBe(400);
    });

    test('returns 404 when document does not exist', async () => {
      const res = await rq.get('/i18n/content-manager/get-fill-from-locale/api::article.article', {
        query: {
          documentId: 'non-existent-doc-id',
          sourceLocale: 'en',
          targetLocale: 'fr',
          collectionType: 'collection-types',
        },
      });

      expect(res.status).toBe(404);
    });

    test('returns data from published version when filling from locale', async () => {
      const createRes = await rq.post('/content-manager/collection-types/api::article.article', {
        body: {
          title: 'English Title',
          content: 'English content',
          locale: 'en',
        },
      });

      expect(createRes.status).toBe(201);
      const documentId = createRes.body.data.documentId;

      const publishRes = await rq.post(
        `/content-manager/collection-types/api::article.article/${documentId}/actions/publish`,
        { body: { locale: 'en' } }
      );
      expect(publishRes.status).toBe(200);

      const res = await rq.get('/i18n/content-manager/get-fill-from-locale/api::article.article', {
        query: {
          documentId,
          sourceLocale: 'en',
          targetLocale: 'fr',
          collectionType: 'collection-types',
        },
      });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
      expect(res.body.data).toMatchObject({
        title: 'English Title',
        content: 'English content',
      });
      expect(res.body.data).not.toHaveProperty('documentId');
      expect(res.body.data).not.toHaveProperty('locale');
    });

    test('returns data from draft when document has no published version', async () => {
      const createRes = await rq.post('/content-manager/collection-types/api::article.article', {
        body: {
          title: 'Draft Only Title',
          content: 'Draft only content',
          locale: 'en',
        },
      });

      expect(createRes.status).toBe(201);
      const documentId = createRes.body.data.documentId;

      const res = await rq.get('/i18n/content-manager/get-fill-from-locale/api::article.article', {
        query: {
          documentId,
          sourceLocale: 'en',
          targetLocale: 'fr',
          collectionType: 'collection-types',
        },
      });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        title: 'Draft Only Title',
        content: 'Draft only content',
      });
    });
  });
});
