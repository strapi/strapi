/**
 * REST Content API coverage for empty populate sort (#26426).
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { documents, stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient } from '../../../../helpers';
import { asRq, type Rq } from '../../utils/rq';
import { createMinimalArticleCategoryResources } from '../resources/minimal-article-category';
import { ARTICLE_UID, setupDocumentServiceApp, type DocumentServiceApp } from '../utils';

const resources = createMinimalArticleCategoryResources();

describe('Empty populate sort (REST Content API)', () => {
  let ctx: DocumentServiceApp;
  let rqContent: Rq;

  beforeAll(async () => {
    ctx = await setupDocumentServiceApp({
      name: 'document-service-relations-empty-populate-sort-rest',
      resources,
    });
    rqContent = asRq(createContentAPIClient(ctx.server, { token: ctx.token }));
  });

  afterAll(stopAllServers);

  const getArticleCategoriesViaRest = async (
    title: string,
    query: Record<string, unknown>
  ): Promise<string[]> => {
    const res = await rqContent({
      method: 'GET',
      url: '/articles',
      qs: {
        filters: { title: { $eq: title } },
        locale: 'en',
        status: 'draft',
        ...query,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveLength(1);

    const categories = res.body.data[0].categories as Array<{ name: string }>;

    return categories.map((category) => category.name);
  };

  test.each([
    ['empty string (sort=)', { populate: { categories: { sort: '' } } }],
    ['comma-only string', { populate: { categories: { sort: ',' } } }],
    ['array of empty strings (sort[0]=)', { populate: { categories: { sort: [''] } } }],
  ])('preserves connect order for REST %s', async (_label, query) => {
    const title = `REST empty populate sort ${_label}`;

    await documents(ctx.server, ARTICLE_UID, 'create', {
      locale: 'en',
      data: {
        title,
        categories: ['Cat2', 'Cat1'],
      },
    });

    const names = await getArticleCategoriesViaRest(title, query);

    expect(names).toEqual(['Cat2-EN', 'Cat1-EN']);
  });
});
