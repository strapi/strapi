import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { documents, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type Client, type TestApp } from '../../../helpers';

const HOMEPAGE_UID: UID.ContentType = 'api::homepage.homepage';
const CATEGORY_UID: UID.ContentType = 'api::category.category';

const localized = { i18n: { localized: true } };

type Entry = Record<string, unknown> & { documentId: Data.DocumentID };

const homepages = [
  {
    title: 'homepage title',
    locale: 'en',
  },
  {
    title: '홈페이지 제목',
    locale: 'ko',
  },
];

const categories = [
  {
    name: 'post',
    locale: 'en',
  },
  {
    name: '게시물',
    locale: 'ko',
  },
];

const data: { homepages: Entry[]; categories: Entry[] } = { homepages: [], categories: [] };

let ctx: TestApp;
let rq: Client;

// Both locales of one document: the first one creates it, the second one is added to it
const createLocalizedDocument = async (
  uid: UID.ContentType,
  [first, ...others]: Array<Record<string, unknown> & { locale: string }>
) => {
  const { locale, ...firstData } = first;
  const created = await documents<Entry>(ctx.server, uid, 'create', { data: firstData, locale });
  const entries = [created];

  for (const { locale: otherLocale, ...otherData } of others) {
    entries.push(
      await documents<Entry>(ctx.server, uid, 'update', {
        documentId: created.documentId,
        locale: otherLocale,
        data: otherData,
      })
    );
  }

  return entries;
};

describe('i18n - Content API', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-content-api',
      scaffold(app) {
        scaffoldContentType(app, {
          kind: 'singleType',
          singularName: 'homepage',
          pluralName: 'homepages',
          displayName: 'Homepage',
          pluginOptions: localized,
          attributes: {
            title: { type: 'string', required: true, pluginOptions: localized },
          },
        });
        scaffoldContentType(app, {
          singularName: 'category',
          pluralName: 'categories',
          displayName: 'Category',
          pluginOptions: localized,
          attributes: {
            name: { type: 'string', pluginOptions: localized },
          },
        });
      },
      seed: {
        locales: [{ name: 'Ko', code: 'ko' }],
        apiTokens: [{ name: 'full-access', type: 'full-access' }],
      },
    });

    rq = createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });

    data.homepages = await createLocalizedDocument(HOMEPAGE_UID, homepages);
    data.categories = await createLocalizedDocument(CATEGORY_UID, categories);
  });

  afterAll(stopAllServers);

  describe('Test collection type', () => {
    test('Filter using the default locale when no parameter is specified', async () => {
      const res = await rq.get('/categories');

      const { status: statusCode, body } = res;

      expect(statusCode).toBe(200);
      expect(Array.isArray(body.data)).toBe(true);
      expect(body.data).toHaveLength(1);
      expect(body.data[0]).toMatchObject(data.categories[0]);
    });

    test('Can filter on any locale', async () => {
      const res = await rq.get('/categories?locale=ko');

      const { status: statusCode, body } = res;

      expect(statusCode).toBe(200);
      expect(Array.isArray(body.data)).toBe(true);
      expect(body.data).toHaveLength(1);
      expect(body.data[0]).toMatchObject(data.categories[1]);
    });
  });

  describe('Test single type', () => {
    test('Filter using the default locale when no parameter is specified', async () => {
      const res = await rq.get('/homepage');

      const { status: statusCode, body } = res;

      expect(statusCode).toBe(200);
      expect(body.data).toMatchObject(data.homepages[0]);
    });

    test('Can filter on any locale', async () => {
      const res = await rq.get('/homepage?locale=ko');

      const { status: statusCode, body } = res;

      expect(statusCode).toBe(200);
      expect(body.data).toMatchObject(data.homepages[1]);
    });
  });
});
