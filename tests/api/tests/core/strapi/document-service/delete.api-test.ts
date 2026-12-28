// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect } from 'vitest';
import { documents, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createTestInTransaction } from '../utils/db-reset';
import type { Fixture } from '../utils/fixtures';
import { createMinimalArticleCategoryResources } from './resources/minimal-article-category';
import {
  ARTICLE_UID,
  createDbHelpers,
  setupDocumentServiceApp,
  type DocumentServiceApp,
} from './utils';

type DeleteResult = { documentId: Data.DocumentID; entries: Fixture[] };

const resources = createMinimalArticleCategoryResources({ withComponents: true });

let ctx: DocumentServiceApp;
const testInTransaction = createTestInTransaction(() => ctx.server);
const { findArticleDb, findArticlesDb } = createDbHelpers(() => ctx.server);

/** The row of a component in its table, read with knex (server/delete.js). */
const findComponentRow = async (uid: UID.Component, id: Data.ID) =>
  (await runInServer<{ row?: Fixture }>(ctx.server, 'delete', 'findRow', { uid, id })).row;

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({
    name: 'document-service-delete',
    resources,
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/delete.js'));
    },
  });
});

afterAll(stopAllServers);

describe('Document Service', () => {
  describe('Delete', () => {
    testInTransaction('Can delete an entire document', async () => {
      const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;
      await documents(ctx.server, ARTICLE_UID, 'delete', {
        documentId: articleDb.documentId,
        locale: '*',
      });

      const articles = await findArticlesDb({ documentId: articleDb.documentId });

      expect(articles).toHaveLength(0);
    });

    testInTransaction('Can delete a document with a component', async () => {
      const componentData = {
        comp: {
          text: 'comp-1',
        },
        dz: [
          {
            __component: 'article.dz-comp',
            name: 'dz-comp-1',
          },
        ],
      } as const;

      const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;
      const updatedArticle = await documents<Fixture>(ctx.server, ARTICLE_UID, 'update', {
        documentId: articleDb.documentId,
        locale: 'en',
        data: {
          comp: componentData.comp,
          dz: [...componentData.dz],
        },
        populate: ['comp', 'dz'],
      });

      await documents(ctx.server, ARTICLE_UID, 'delete', {
        documentId: articleDb.documentId,
        locale: 'en',
      });

      const comp = await findComponentRow('article.comp', updatedArticle.comp.id);
      const dz = await findComponentRow('article.dz-comp', updatedArticle.dz.at(0)!.id);

      expect(comp).toBeUndefined();
      expect(dz).toBeUndefined();
    });

    testInTransaction('Can delete a single document locale', async () => {
      const articleDb = (await findArticleDb({ title: 'Article1-Draft-NL' }))!;
      await documents(ctx.server, ARTICLE_UID, 'delete', {
        documentId: articleDb.documentId,
        locale: 'nl',
      });

      const articles = await findArticlesDb({ documentId: articleDb.documentId });

      expect(articles.length).toBeGreaterThan(0);
      articles.forEach((article) => {
        expect(article.locale).not.toBe('nl');
      });
    });

    testInTransaction(
      'Can delete a single document locale and populate the deleted entry',
      async () => {
        const articleDb = (await findArticleDb({ title: 'Article1-Draft-NL' }))!;

        const deletedDocument = await documents<DeleteResult>(ctx.server, ARTICLE_UID, 'delete', {
          documentId: articleDb.documentId,
          locale: 'nl',
          populate: { categories: true },
        });

        expect(deletedDocument.entries).toHaveLength(1);
        expect(deletedDocument.entries[0]).toMatchObject({
          documentId: articleDb.documentId,
          locale: 'nl',
          categories: [{ documentId: 'Cat1', name: 'Cat1-NL' }],
        });

        const articles = await findArticlesDb({ documentId: articleDb.documentId });

        expect(articles.length).toBeGreaterThan(0);
        articles.forEach((article) => {
          expect(article.locale).not.toBe('nl');
        });
      }
    );

    testInTransaction('Status is ignored when deleting a document', async () => {
      const articleDb = (await findArticleDb({ title: 'Article2-Draft-EN' }))!;
      await documents(ctx.server, ARTICLE_UID, 'delete', {
        documentId: articleDb.documentId,
        status: 'published',
      });

      const articles = await findArticlesDb({ documentId: articleDb.documentId });

      expect(articles.length).toBe(0);
    });

    testInTransaction('Cannot delete only the draft of a document', async () => {
      const articleDb = (await findArticleDb({ title: 'Article2-Draft-EN' }))!;
      // Publish so draft and published versions exist, and a partial delete would be visible
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: articleDb.documentId });
      const articlesBefore = await findArticlesDb({ documentId: articleDb.documentId });
      expect(articlesBefore).toHaveLength(2);

      const deletion = documents(ctx.server, ARTICLE_UID, 'delete', {
        documentId: articleDb.documentId,
        status: 'draft',
      });

      await expect(deletion).rejects.toMatchObject({ name: 'ValidationError' });
      await expect(deletion).rejects.toThrow('Cannot delete only the draft of a document');

      const articlesAfter = await findArticlesDb({ documentId: articleDb.documentId });

      expect(articlesAfter).toHaveLength(articlesBefore.length);
    });
  });
});
