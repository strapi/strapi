import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';

let ctx: TestApp;
let rq: Client;

const localized = { i18n: { localized: true } };

const data: { categories: Array<{ id: Data.ID; documentId: Data.DocumentID }> } = {
  categories: [],
};

const createCategory = async (name: string, locale = 'en') => {
  const res = await rq.post('/content-manager/collection-types/api::category.category', {
    body: {
      name,
      locale,
    },
  });
  expect(res.status).toBe(201);

  return res.body.data;
};

const addLocaleToDocument = async (documentId: Data.DocumentID, locale: string, name: string) => {
  const res = await rq.put(
    `/content-manager/collection-types/api::category.category/${documentId}`,
    {
      query: {
        locale,
      },
      body: {
        name,
        locale,
      },
    }
  );
  expect(res.status).toBe(200);

  return res.body.data;
};

describe('i18n - Content API', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-cm-crud',
      scaffold(app) {
        scaffoldContentType(app, {
          singularName: 'category',
          pluralName: 'categories',
          displayName: 'Category',
          pluginOptions: localized,
          attributes: {
            name: { type: 'string', unique: true, pluginOptions: localized },
          },
        });
      },
      seed: {
        locales: [
          { name: 'Korean', code: 'ko' },
          { name: 'Italian', code: 'it' },
          { name: 'French', code: 'fr' },
          { name: 'Spanish (Argentina)', code: 'es-AR' },
        ],
        adminUsers: [SUPER_ADMIN],
      },
    });

    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  describe('Create', () => {
    test('default locale', async () => {
      const res = await rq.post('/content-manager/collection-types/api::category.category', {
        body: {
          name: 'category in english',
        },
      });

      const { status: statusCode, body } = res;

      expect(statusCode).toBe(201);
      expect(body.data).toMatchObject({
        locale: 'en',
        name: 'category in english',
      });
      data.categories.push(res.body.data);
    });

    test('non-default locale', async () => {
      const res = await rq.post('/content-manager/collection-types/api::category.category', {
        body: {
          name: 'category in korean',
        },
        query: {
          locale: 'ko',
        },
      });

      const { status: statusCode, body } = res;

      expect(statusCode).toBe(201);
      expect(body.data).toMatchObject({
        locale: 'ko',
        name: 'category in korean',
      });
      data.categories.push(body.data);
    });

    // This tests is sensible to foreign keys deadlocks
    // foreign keys deadlock example: https://gist.github.com/roustem/db2398aa38be0cc88364
    test('all related locales', async () => {
      let res;

      for (const locale of ['ko', 'it', 'fr', 'es-AR']) {
        res = await rq.post(`/content-manager/collection-types/api::category.category`, {
          query: {
            locale,
            relatedEntityId: data.categories[0].id,
          },
          body: {
            name: `category in ${locale}`,
            locale,
          },
        });

        expect(res.status).toBe(201);
        expect(res.body.data.locale).toBe(locale);
      }
      const { status: statusCode, body } = res!;

      expect(statusCode).toBe(201);
      data.categories.push(body.data);
    });

    test('should not be able to duplicate unique field values within the same locale', async () => {
      const res = await rq.post(`/content-manager/collection-types/api::category.category`, {
        body: {
          name: `category in english`,
        },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toEqual('This attribute must be unique');
    });
  });

  describe('Find locale', () => {
    test('Can find a locale if it exists', async () => {
      // Create locale
      const res = await rq.post('/content-manager/collection-types/api::category.category', {
        body: {
          name: 'categoría',
          locale: 'es-AR',
        },
      });
      expect(res.status).toBe(201);

      // Can find it
      const locale = await rq.get(
        `/content-manager/collection-types/api::category.category/${res.body.data.documentId}`,
        {
          query: {
            locale: 'es-AR',
          },
        }
      );

      expect(locale.status).toBe(200);
      expect(locale.body).toMatchObject({
        data: {
          locale: 'es-AR',
          name: 'categoría',
        },
      });
    });

    test('Not existing locale in an existing document returns empty body', async () => {
      // Create default locale
      const res = await rq.post('/content-manager/collection-types/api::category.category', {
        body: {
          name: 'other category in english',
          locale: 'en',
        },
      });
      expect(res.status).toBe(201);

      // Find by another language
      const locale = await rq.get(
        `/content-manager/collection-types/api::category.category/${res.body.data.documentId}`,
        {
          query: {
            locale: 'es-AR',
          },
        }
      );

      expect(locale.status).toBe(200);
      expect(locale.body.data).toEqual({});
    });
  });

  describe('Bulk Delete', () => {
    test('if locale is not provided, should delete only the default locale', async () => {
      const enCategory = await createCategory('Category');
      await addLocaleToDocument(enCategory.documentId, 'es-AR', 'Categoria 1');

      const res = await rq.post(
        '/content-manager/collection-types/api::category.category/actions/bulkDelete',
        {
          body: {
            documentIds: [enCategory.documentId],
          },
        }
      );

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ count: 1 });
    });

    test('if locale is provided, should delete the document in the specified locale', async () => {
      const enCategory = await createCategory('Category 2');
      await addLocaleToDocument(enCategory.documentId, 'es-AR', 'Categoria 2');

      const res = await rq.post(
        '/content-manager/collection-types/api::category.category/actions/bulkDelete',
        {
          query: {
            locale: 'es-AR',
          },
          body: {
            documentIds: [enCategory.documentId],
          },
        }
      );

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ count: 1 });
    });

    test('if one document doesnt exist in the specified locale, should ignore it', async () => {
      const category1 = await createCategory('Category 3');
      await addLocaleToDocument(category1.documentId, 'es-AR', 'Categoria 3');
      const category2 = await createCategory('Category 4');

      const res = await rq.post(
        '/content-manager/collection-types/api::category.category/actions/bulkDelete',
        {
          query: {
            locale: 'es-AR',
          },
          body: {
            documentIds: [category1.documentId, category2.documentId],
          },
        }
      );

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ count: 1 });
    });
  });
});
