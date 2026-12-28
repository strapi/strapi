// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { documents, queryDb, stopAllServers } from '@strapi/tests-shared';
import type { Data } from '@strapi/types';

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
const { findArticleDb, findArticlesDb } = createDbHelpers(() => ctx.server);

const publishArticle = async (params: Record<string, unknown>) => {
  return documents(ctx.server, ARTICLE_UID, 'publish', { ...params });
};

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({ name: 'document-service-publish', resources });
});

afterAll(stopAllServers);

describe('Document Service', () => {
  describe('Publish', () => {
    testInTransaction('Publishing keeps creator fields from the draft', async () => {
      const articleDb = await findArticleDb({ title: 'Article1-Draft-EN' });

      await publishArticle({ documentId: articleDb!.documentId });

      const publishedArticle = await findArticleDb(
        {
          documentId: articleDb!.documentId,
          locale: 'en',
          publishedAt: { $notNull: true },
        },
        ['createdBy', 'updatedBy'] // populate creator fields
      );

      expect(publishedArticle).not.toBeNull();
      expect(publishedArticle!.createdBy).toBeDefined();
      expect(publishedArticle!.updatedBy).toBeDefined();
    });

    testInTransaction('Can publish all locales of a document', async () => {
      const articleDb = await findArticleDb({ title: 'Article1-Draft-EN' });

      const result = await publishArticle({
        documentId: articleDb!.documentId,
        locale: '*',
      });

      expect(result).not.toBeNull();

      const [draftArticlesDb, publishedArticlesDb] = await Promise.all([
        findArticlesDb({
          documentId: articleDb!.documentId,
          publishedAt: { $null: true },
        }),
        findArticlesDb({
          documentId: articleDb!.documentId,
          publishedAt: { $notNull: true },
        }),
      ]);

      // All locales should have been published
      expect(draftArticlesDb.length).toBeGreaterThanOrEqual(3);
      expect(publishedArticlesDb.length).toBe(draftArticlesDb.length);
      publishedArticlesDb.forEach((article) => {
        expect(article.publishedAt).not.toBeNull();
      });
    });

    testInTransaction(
      'Publishing an already published document should discard the original document',
      async () => {
        const articleDb = await findArticleDb({ title: 'Article1-Draft-EN' });

        // Publish twice should not create two new published versions,
        // the second published version should replace the first one
        await publishArticle({ documentId: articleDb!.documentId });
        await publishArticle({ documentId: articleDb!.documentId });

        const [draftArticlesDb, publishedArticlesDb] = await Promise.all([
          findArticlesDb({
            documentId: articleDb!.documentId,
            locale: 'en',
            publishedAt: { $null: true },
          }),
          findArticlesDb({
            documentId: articleDb!.documentId,
            locale: 'en',
            publishedAt: { $notNull: true },
          }),
        ]);

        // All locales should have been published
        expect(draftArticlesDb.length).toBeGreaterThan(0);
        expect(publishedArticlesDb.length).toBe(draftArticlesDb.length);
        publishedArticlesDb.forEach((article) => {
          expect(article.publishedAt).not.toBeNull();
        });
      }
    );

    testInTransaction('Should publish default locale if no locale is provided', async () => {
      const articleDb = await findArticleDb({ title: 'Article1-Draft-EN' });

      const result = await documents(ctx.server, ARTICLE_UID, 'publish', {
        documentId: articleDb!.documentId,
      });

      expect(result).not.toBeNull();

      const [draftArticlesDb, publishedArticlesDb] = await Promise.all([
        findArticlesDb({
          documentId: articleDb!.documentId,
          publishedAt: { $null: true },
        }),
        findArticlesDb({
          documentId: articleDb!.documentId,
          publishedAt: { $notNull: true },
        }),
      ]);

      // All locales should have been published
      expect(draftArticlesDb.length).toBeGreaterThan(0);
      expect(publishedArticlesDb.length).toBe(1);
      publishedArticlesDb.forEach((article) => {
        expect(article.publishedAt).not.toBeNull();
      });
    });

    testInTransaction('Can publish a single locale', async () => {
      const articlesDb = await findArticlesDb({ documentId: 'Article1', publishedAt: null });
      const documentId: Data.DocumentID = articlesDb.at(0)!.documentId;

      const result = await publishArticle({
        documentId,
        locale: 'en', // should only publish the english locale
      });

      expect(result).not.toBeNull();

      const [draftArticlesDb, publishedArticlesDb] = await Promise.all([
        findArticlesDb({
          documentId,
          publishedAt: { $null: true },
        }),
        findArticlesDb({
          documentId,
          publishedAt: { $notNull: true },
        }),
      ]);

      // Original drafts should still be there
      expect(draftArticlesDb.length).toBe(articlesDb.length);

      // All locales should have been published
      // Only the english locale should have been published
      expect(publishedArticlesDb.length).toBe(1);
      expect(publishedArticlesDb[0].locale).toBe('en');
    });

    testInTransaction('publish multiple locales of the same document', async () => {
      const articlesDb = await findArticlesDb({ documentId: 'Article1', publishedAt: null });
      const documentId: Data.DocumentID = articlesDb.at(0)!.documentId;

      const result = await documents(ctx.server, ARTICLE_UID, 'publish', {
        documentId,
        locale: ['en', 'it'],
      });

      expect(result).not.toBeNull();

      const [draftArticlesDb, publishedArticlesDb] = await Promise.all([
        findArticlesDb({
          documentId,
          publishedAt: { $null: true },
        }),
        findArticlesDb({
          documentId,
          publishedAt: { $notNull: true },
        }),
      ]);

      // Original drafts should still be there
      expect(draftArticlesDb.length).toBe(articlesDb.length);

      expect(publishedArticlesDb.length).toBe(2);
      publishedArticlesDb.forEach((article) => {
        expect(['en', 'it']).toContain(article.locale);
      });
    });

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
            documents(ctx.server, ARTICLE_UID, 'publish', { documentId, locale: '*' })
          ).rejects.toThrow('Cannot publish a document without a documentId');

          // Legacy rows are left untouched
          expect(await findArticlesDb({ documentId })).toEqual(legacyRows);
        }
      );
    });
  });
});
