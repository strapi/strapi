/**
 * Empty populate sort must not set orderBy, so join-table connect order is preserved (#26426).
 *
 * GraphQL nested fields default to sort: []. REST clients typically omit sort or send empty
 * strings (see REST cases in empty-populate-sort-rest.api-test.ts). qs `sort[]` → `[null]` is
 * covered in @strapi/utils unit tests.
 */
// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { documents, stopAllServers } from '@strapi/tests-shared';

import { createTestInTransaction } from '../../utils/db-reset';
import type { Fixture } from '../../utils/fixtures';
import { createMinimalArticleCategoryResources } from '../resources/minimal-article-category';
import { ARTICLE_UID, setupDocumentServiceApp, type DocumentServiceApp } from '../utils';

/** An article with its categories populated. */
type Article = Fixture & { categories: Array<Fixture & { name: string }> };

const categoryNames = (article: { categories: Array<{ name: string }> }) =>
  article.categories.map((category) => category.name);

const resources = createMinimalArticleCategoryResources();

describe('Empty populate sort (Document Service)', () => {
  let ctx: DocumentServiceApp;
  const testInTransaction = createTestInTransaction(() => ctx.server);

  beforeAll(async () => {
    ctx = await setupDocumentServiceApp({
      name: 'document-service-relations-empty-populate-sort-document-service',
      resources,
    });
  });

  afterAll(stopAllServers);

  testInTransaction('preserves manyToMany connect order when nested sort is omitted', async () => {
    const article = await documents<Article>(ctx.server, ARTICLE_UID, 'create', {
      locale: 'en',
      data: {
        title: 'Empty populate sort omitted',
        categories: ['Cat2', 'Cat1'],
      },
      populate: { categories: true },
    });

    expect(categoryNames(article)).toEqual(['Cat2-EN', 'Cat1-EN']);
  });

  test.each([
    ['empty array (GraphQL default)', { sort: [] }],
    ['empty string', { sort: '' }],
    ['empty object', { sort: {} }],
  ])(
    'preserves manyToMany connect order when populate sort is %s',
    async (_label, populateCategories) => {
      const article = await documents<Article>(ctx.server, ARTICLE_UID, 'create', {
        locale: 'en',
        data: {
          title: `Empty populate sort ${_label}`,
          categories: ['Cat2', 'Cat1'],
        },
        populate: { categories: populateCategories },
      });

      expect(categoryNames(article)).toEqual(['Cat2-EN', 'Cat1-EN']);
    }
  );
});
