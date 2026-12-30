import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

/**
 * Rows of a content type without i18n have `locale: null`. The Content Manager delete and
 * unpublish handlers filtered those rows on the requested locale, so a request with a specific
 * locale (e.g. `?locale=en`) matched nothing: 404 on delete, nothing unpublished on bulk unpublish.
 * The locale is now only applied to localized content types.
 *
 * Related to https://github.com/strapi/strapi/issues/26238
 */
const ARTICLE_UID: UID.CollectionType = 'api::article.article';
const HOMEPAGE_UID: UID.SingleType = 'api::homepage.homepage';
const PRODUCT_UID: UID.CollectionType = 'api::product.product';

const article: ContentTypeDefinition = {
  displayName: 'Article',
  singularName: 'article',
  pluralName: 'articles',
  draftAndPublish: true,
  attributes: { title: { type: 'string' } },
};

const homepage: ContentTypeDefinition = {
  kind: 'singleType',
  displayName: 'Homepage',
  singularName: 'homepage',
  pluralName: 'homepages',
  draftAndPublish: true,
  attributes: { title: { type: 'string' } },
};

const product: ContentTypeDefinition = {
  displayName: 'Product',
  singularName: 'product',
  pluralName: 'products',
  draftAndPublish: true,
  pluginOptions: { i18n: { localized: true } },
  attributes: { name: { type: 'string', pluginOptions: { i18n: { localized: true } } } },
};

let ctx: TestApp;
let rq: Rq;

const createArticle = async ({ publish = false } = {}): Promise<Data.DocumentID> => {
  const doc = await documents<{ documentId: Data.DocumentID }>(ctx.server, ARTICLE_UID, 'create', {
    data: { title: 'Article' },
  });

  if (publish) {
    await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: doc.documentId });
  }

  return doc.documentId;
};

const findArticle = (documentId: Data.DocumentID, status: 'draft' | 'published') =>
  documents(ctx.server, ARTICLE_UID, 'findOne', { documentId, status });

const deleteArticle = (documentId: Data.DocumentID, qs?: Record<string, unknown>) =>
  rq({
    method: 'DELETE',
    url: `/content-manager/collection-types/${ARTICLE_UID}/${documentId}`,
    qs,
  });

describe('CM API - Delete and unpublish a type without i18n with a locale', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-delete-non-i18n-locale',
      scaffold(app) {
        scaffoldContentType(app, article);
        scaffoldContentType(app, homepage);
        scaffoldContentType(app, product);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    const localeRes = await rq({
      method: 'POST',
      url: '/i18n/locales',
      body: { code: 'fr', name: 'French (fr)', isDefault: false },
    });
    expect(localeRes.statusCode).toBe(200);
  });

  afterAll(stopAllServers);

  describe('Collection type delete', () => {
    test('deletes a draft without a locale', async () => {
      const documentId = await createArticle();

      const res = await deleteArticle(documentId);

      expect(res.statusCode).toBe(200);
      expect(await findArticle(documentId, 'draft')).toBeNull();
    });

    test.each([['en'], ['*']])('deletes a draft with locale=%s', async (locale) => {
      const documentId = await createArticle();

      const res = await deleteArticle(documentId, { locale });

      expect(res.statusCode).toBe(200);
      expect(await findArticle(documentId, 'draft')).toBeNull();
    });

    test.each([['en'], ['*']])('deletes a published entry with locale=%s', async (locale) => {
      const documentId = await createArticle({ publish: true });

      const res = await deleteArticle(documentId, { locale });

      expect(res.statusCode).toBe(200);
      expect(await findArticle(documentId, 'draft')).toBeNull();
      expect(await findArticle(documentId, 'published')).toBeNull();
    });
  });

  test('Single type delete with locale=en', async () => {
    await documents(ctx.server, HOMEPAGE_UID, 'create', { data: { title: 'Home' } });

    const res = await rq({
      method: 'DELETE',
      url: `/content-manager/single-types/${HOMEPAGE_UID}`,
      qs: { locale: 'en' },
    });

    expect(res.statusCode).toBe(200);
    expect(await documents(ctx.server, HOMEPAGE_UID, 'findFirst', {})).toBeNull();
  });

  test('Bulk delete with locale en', async () => {
    const documentIds = [await createArticle(), await createArticle({ publish: true })];

    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${ARTICLE_UID}/actions/bulkDelete`,
      body: { documentIds, locale: 'en' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ count: 2 });
    for (const documentId of documentIds) {
      expect(await findArticle(documentId, 'draft')).toBeNull();
    }
  });

  test('Bulk unpublish with locale en', async () => {
    const documentIds = [
      await createArticle({ publish: true }),
      await createArticle({ publish: true }),
    ];

    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${ARTICLE_UID}/actions/bulkUnpublish`,
      body: { documentIds, locale: 'en' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ count: 2 });
    for (const documentId of documentIds) {
      expect(await findArticle(documentId, 'published')).toBeNull();
      expect(await findArticle(documentId, 'draft')).not.toBeNull();
    }
  });

  test('Localized type: deleting one locale keeps the others', async () => {
    const { documentId } = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      PRODUCT_UID,
      'create',
      { data: { name: 'Product en' }, locale: 'en' }
    );
    await documents(ctx.server, PRODUCT_UID, 'update', {
      documentId,
      locale: 'fr',
      data: { name: 'Product fr' },
    });

    const res = await rq({
      method: 'DELETE',
      url: `/content-manager/collection-types/${PRODUCT_UID}/${documentId}`,
      qs: { locale: 'en' },
    });

    expect(res.statusCode).toBe(200);
    expect(
      await documents(ctx.server, PRODUCT_UID, 'findOne', { documentId, locale: 'en' })
    ).toBeNull();
    expect(
      await documents(ctx.server, PRODUCT_UID, 'findOne', { documentId, locale: 'fr' })
    ).toMatchObject({ name: 'Product fr' });
  });
});
