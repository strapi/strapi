// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { documents, stopAllServers } from '@strapi/tests-shared';

import { createTestInTransaction } from '../utils/db-reset';
import type { Fixture } from '../utils/fixtures';
import { createMinimalArticleCategoryResources } from './resources/minimal-article-category';
import {
  ARTICLE_UID,
  AUTHOR_UID,
  createDbHelpers,
  setupDocumentServiceApp,
  type DocumentServiceApp,
} from './utils';

const resources = createMinimalArticleCategoryResources({
  withComponents: true,
  withAuthor: true,
  withCategory: false,
  withFixtures: false,
});

let ctx: DocumentServiceApp;
const testInTransaction = createTestInTransaction(() => ctx.server);
const { findArticlesDb } = createDbHelpers(() => ctx.server);

const createArticle = async (params: Record<string, unknown>) => {
  return documents<Fixture>(ctx.server, ARTICLE_UID, 'create', { populate: '*', ...params });
};

const createAuthor = async (params: Record<string, unknown>) => {
  return documents<Fixture>(ctx.server, AUTHOR_UID, 'create', params);
};

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({ name: 'document-service-create', resources });
});

afterAll(stopAllServers);

describe('Document Service', () => {
  describe('Create', () => {
    testInTransaction('Can create a draft document', async () => {
      const data = {
        title: 'Article',
        comp: {
          text: 'comp-1',
        },
        dz: [
          {
            __component: 'article.dz-comp',
            name: 'dz-comp-1',
          },
        ],
      };

      const article = await createArticle({ data });

      // verify that the returned document was updated
      expect(article).toMatchObject({
        ...data,
        locale: 'en', // default locale
        publishedAt: null, // should be a draft
      });

      const articles = await findArticlesDb({ documentId: article.documentId });
      // Only one article should have been created
      expect(articles).toHaveLength(1);
    });

    testInTransaction('Can create an article in dutch', async () => {
      const article = await createArticle({
        locale: 'nl',
        data: { title: 'Article' },
      });

      // verify that the returned document was updated
      expect(article).toMatchObject({
        title: 'Article',
        locale: 'nl', // selected locale
        publishedAt: null, // should be a draft
      });
    });

    testInTransaction('Can draft and publish', async () => {
      const article = await createArticle({
        data: { title: 'Article' },
        status: 'published',
      });

      expect(article).toMatchObject({
        title: 'Article',
        publishedAt: expect.any(String),
      });
    });

    testInTransaction('publishedAt attribute is ignored when creating document', async () => {
      const article = await createArticle({
        data: { title: 'Article', publishedAt: new Date() },
      });

      expect(article).toMatchObject({
        title: 'Article',
        publishedAt: null, // should be a draft
      });
    });

    testInTransaction('ignores locale parameter on non-localized content type', async () => {
      const author = await createAuthor({
        // Should be ignored on non-localized content types
        locale: 'nl',
        data: { name: 'Author' },
      });

      // verify that the returned document was updated
      expect(author).toMatchObject({
        name: 'Author',
        locale: null, // should be null, as it is not a localized content type
      });
    });

    describe.each([
      ['null', null],
      ['an empty string', ''],
      ['undefined', undefined],
    ])('documentId is %s in data', (_label, documentId) => {
      testInTransaction('generates a valid documentId instead of persisting it', async () => {
        const article = await createArticle({
          data: { documentId, title: 'Article' },
        });

        expect(article).toMatchObject({
          title: 'Article',
          documentId: expect.any(String),
        });
        expect(article.documentId).not.toBe('');

        const articles = await findArticlesDb({ id: article.id });
        expect(articles).toHaveLength(1);
        expect(articles[0].documentId).toBe(article.documentId);
      });
    });

    testInTransaction('keeps an explicitly provided documentId', async () => {
      const article = await createArticle({
        data: { documentId: 'my-document-id', title: 'Article' },
      });

      expect(article).toMatchObject({
        title: 'Article',
        documentId: 'my-document-id',
      });
    });
  });

  describe('Update', () => {
    testInTransaction('cannot change the documentId of a document', async () => {
      const article = await createArticle({ data: { title: 'Article' } });

      const updatedArticle = await documents<Fixture>(ctx.server, ARTICLE_UID, 'update', {
        documentId: article.documentId,
        data: { documentId: null, title: 'Updated Article' },
      });

      expect(updatedArticle).toMatchObject({
        title: 'Updated Article',
        documentId: article.documentId,
      });

      const articles = await findArticlesDb({ id: article.id });
      expect(articles).toHaveLength(1);
      expect(articles[0].documentId).toBe(article.documentId);
    });
  });
});
