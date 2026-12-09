// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { documents, queryDb, stopAllServers } from '@strapi/tests-shared';

import { createTestInTransaction } from '../utils/db-reset';
import resources from './resources/article-query';
import {
  ARTICLE_UID,
  createDbHelpers,
  setupDocumentServiceApp,
  type DocumentServiceApp,
} from './utils';

let ctx: DocumentServiceApp;
const testInTransaction = createTestInTransaction(() => ctx.server);
const { findArticleDb, findArticlesDb, findPublishedArticlesDb } = createDbHelpers(
  () => ctx.server
);

const publishArticle = async (params: Record<string, unknown>) => {
  return documents(ctx.server, ARTICLE_UID, 'publish', { ...params });
};

const unpublishArticle = async (params: Record<string, unknown>) => {
  return documents(ctx.server, ARTICLE_UID, 'unpublish', { ...params });
};

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({ name: 'document-service-unpublish', resources });
});

afterAll(stopAllServers);

describe('Document Service', () => {
  describe('Unpublish', () => {
    testInTransaction('Can unpublish all locales of a document', async () => {
      const articleDb = await findArticleDb({ title: 'Article1-Draft-EN' });

      // Publish first all locales
      await publishArticle({ documentId: articleDb!.documentId, locale: '*' });
      // Unpublish all locales
      await unpublishArticle({ documentId: articleDb!.documentId, locale: '*' });

      const publishedArticles = await findPublishedArticlesDb(articleDb!.documentId);

      // All locales should have been unpublished
      expect(publishedArticles.length).toBe(0);
    });

    testInTransaction('unpublish single locale of document', async () => {
      const articleDb = await findArticleDb({ title: 'Article1-Draft-EN' });

      // Publish first all locales
      await publishArticle({ documentId: articleDb!.documentId, locale: '*' });
      const publishedArticlesBefore = await findPublishedArticlesDb(articleDb!.documentId);

      await unpublishArticle({ documentId: articleDb!.documentId, locale: 'en' });

      const publishedArticlesAfter = await findPublishedArticlesDb(articleDb!.documentId);

      // Sanity check to validate there are multiple locales
      expect(publishedArticlesBefore.length).toBeGreaterThan(1);
      // Only the english locale should have been unpublished
      expect(publishedArticlesAfter.length).toBe(publishedArticlesBefore.length - 1);
      publishedArticlesAfter.forEach((article) => {
        expect(article.locale).not.toBe('en');
      });
    });

    test.todo('unpublish multiple locales of a document');

    describe.each([
      ['null', null],
      ['an empty string', ''],
    ])('documentId is %s', (_label, documentId) => {
      testInTransaction(
        'rejects instead of matching legacy rows without a documentId',
        async () => {
          // Simulate rows left behind by the bug that persisted an empty document_id
          const articleDb = await findArticleDb({ title: 'Article1-Draft-EN' });
          await queryDb(ctx.server, ARTICLE_UID, 'updateMany', {
            where: { documentId: articleDb!.documentId },
            data: { documentId },
          });
          const legacyRows = await findArticlesDb({ documentId });

          await expect(
            documents(ctx.server, ARTICLE_UID, 'unpublish', { documentId, locale: '*' })
          ).rejects.toThrow('Cannot unpublish a document without a documentId');

          // Legacy rows are left untouched
          expect(await findArticlesDb({ documentId })).toEqual(legacyRows);
        }
      );
    });
  });
});
