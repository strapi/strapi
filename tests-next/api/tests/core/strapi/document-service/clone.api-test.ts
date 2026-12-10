// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect } from 'vitest';
import { documents, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';
import type { Data } from '@strapi/types';

import { createTestInTransaction } from '../utils/db-reset';
import type { Fixture } from '../utils/fixtures';
import resources from './resources/index';
import {
  ARTICLE_UID,
  createDbHelpers,
  setupDocumentServiceApp,
  type DocumentServiceApp,
} from './utils';

type CloneResult = { documentId?: Data.DocumentID; entries: Fixture[] };

let ctx: DocumentServiceApp;
const testInTransaction = createTestInTransaction(() => ctx.server);
const { findArticleDb, findArticlesDb } = createDbHelpers(() => ctx.server);

/** `clone` with `api.documents.strictParams` set to true around the call (server/clone.js). */
const cloneWithStrictParams = (params: Record<string, unknown>) =>
  runInServer<CloneResult>(ctx.server, 'clone', 'cloneWithStrictParams', {
    uid: ARTICLE_UID,
    params,
  });

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({
    name: 'document-service-clone',
    resources,
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/clone.js'));
    },
  });
});

afterAll(stopAllServers);

describe('Document Service', () => {
  describe('clone', () => {
    testInTransaction('clone a document locale', async () => {
      const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;

      const result = await documents<CloneResult>(ctx.server, ARTICLE_UID, 'clone', {
        documentId: articleDb.documentId,
        locale: 'en', // should only clone the english locale
        data: { title: 'Cloned Document' },
      });

      expect(result).not.toBeNull();

      const clonedArticlesDb = await findArticlesDb({ documentId: result.documentId });

      // all articles should be in draft, and only one should be english
      expect(clonedArticlesDb.length).toBe(1);
      expect(clonedArticlesDb[0]).toMatchObject({
        // FIXME: this should be the same as the original article
        // password: articleDb.password,
        private: articleDb.private,
        title: 'Cloned Document',
        locale: 'en',
        publishedAt: null,
      });

      // Original article should not be modified
      const originalArticleDb = await findArticleDb({ documentId: articleDb.documentId });
      expect(originalArticleDb).toMatchObject(articleDb);
    });

    testInTransaction('clone all document locales ', async () => {
      const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;

      const result = await documents<CloneResult>(ctx.server, ARTICLE_UID, 'clone', {
        documentId: articleDb.documentId,
        data: {
          title: 'Cloned Document', // Clone all locales
        },
        locale: '*',
      });

      expect(result).not.toBeNull();

      const originalArticlesDb = await findArticlesDb({
        documentId: articleDb.documentId,
        publishedAt: null,
      });
      const clonedArticlesDb = await findArticlesDb({ documentId: result.documentId });

      // all articles should be in draft, and all locales should be cloned
      expect(clonedArticlesDb.length).toBe(originalArticlesDb.length);
      clonedArticlesDb.forEach((article) => {
        expect(article).toMatchObject({
          title: 'Cloned Document',
          publishedAt: null,
        });
      });
    });

    testInTransaction('clone a document with components', async () => {
      const articlesDb = await findArticlesDb({ documentId: 'Article1' });
      const documentId = articlesDb.at(0)!.documentId;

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

      // update article
      const clonedArticle = await documents<CloneResult>(ctx.server, ARTICLE_UID, 'clone', {
        documentId,
        locale: 'en',
        data: {
          comp: componentData.comp,
          dz: [...componentData.dz],
        },
        populate: ['comp', 'dz'],
      });

      // Cloned articles should have the components
      expect(clonedArticle.entries.length).toBe(1);
      expect(clonedArticle.entries[0]).toMatchObject({
        ...componentData,
        publishedAt: null,
      });
    });

    testInTransaction.todo('clone a document with media');

    testInTransaction('clone a document with manyToMany relations', async () => {
      const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;

      const result = await documents<CloneResult>(ctx.server, ARTICLE_UID, 'clone', {
        documentId: articleDb.documentId,
        locale: 'en',
        data: { title: 'Cloned with relations' },
        populate: { categories: true },
      });

      expect(result).not.toBeNull();
      expect(result.entries).toHaveLength(1);
      expect(result.entries[0].title).toBe('Cloned with relations');
      expect(result.entries[0].categories).toEqual(
        expect.arrayContaining([expect.objectContaining({ documentId: 'Cat1' })])
      );
    });

    testInTransaction('clone non existing document', async () => {
      const resultPromise = await documents<CloneResult>(ctx.server, ARTICLE_UID, 'clone', {
        documentId: '1234',
        data: {
          title: 'Cloned Document',
        },
      });

      expect(resultPromise).toMatchObject({ entries: [] });
      expect(resultPromise.documentId).toBeUndefined();
    });

    /**
     * Simulate params that content-manager sends for auto-clone (minimal body after sanitize).
     * Ensures clone works with strictParams and does not reject valid controller-style params.
     */
    testInTransaction(
      'clone with strictParams true and minimal params (like auto-clone)',
      async () => {
        const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;
        const result = await cloneWithStrictParams({
          documentId: articleDb.documentId,
          data: {},
          populate: [],
        });
        expect(result).not.toBeNull();
        expect(result.entries.length).toBeGreaterThanOrEqual(1);
      }
    );

    testInTransaction(
      'clone with strictParams true and locale (like clone with locale)',
      async () => {
        const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;
        const result = await cloneWithStrictParams({
          documentId: articleDb.documentId,
          locale: 'en',
          data: { title: 'Cloned with strict' },
          populate: [],
        });
        expect(result).not.toBeNull();
        expect(result.entries).toHaveLength(1);
        expect(result.entries[0]).toMatchObject({ locale: 'en', title: 'Cloned with strict' });
      }
    );
  });
});
