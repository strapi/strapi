// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documents, stopAllServers } from '@strapi/tests-shared';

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
  withAuthor: true,
  withFindOneFixtures: true,
});

let ctx: DocumentServiceApp;
const { findArticleDb, findAuthorDb } = createDbHelpers(() => ctx.server);

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({ name: 'document-service-find-one', resources });
});

afterAll(stopAllServers);

describe('Document Service', () => {
  describe('FindOne', () => {
    it('find one document returns defaults', async () => {
      const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;

      const article = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findOne', {
        documentId: articleDb.documentId,
      });

      expect(article).toMatchObject(articleDb);
    });

    it('find one document in english', async () => {
      const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;

      const article = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findOne', {
        documentId: articleDb.documentId,
        locale: 'en',
      });

      expect(article).toMatchObject(articleDb);
    });

    it('unable to findOne on multiple locales', async () => {
      const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;

      await expect(
        documents(ctx.server, ARTICLE_UID, 'findOne', {
          documentId: articleDb.documentId,
          locale: ['en', 'fr'],
        })
      ).rejects.toMatchObject({
        name: 'ValidationError',
        message: expect.stringContaining(
          `Invalid locale param en,fr provided. Document locales must be strings.`
        ),
      });
    });

    it('find one published document', async () => {
      const articleDb = (await findArticleDb({ title: 'Article2-Published-EN' }))!;

      const article = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findOne', {
        documentId: articleDb.documentId,
        status: 'published',
      });

      expect(article).toMatchObject(articleDb);
    });

    it('find one draft document', async () => {
      const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;

      const article = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findOne', {
        documentId: articleDb.documentId,
        status: 'draft',
      });

      expect(article).toMatchObject(articleDb);
    });

    it('ignores locale parameter on non-localized content type', async () => {
      const authorDb = (await findAuthorDb({ name: 'Author1-Draft' }))!;

      // Locale should be ignored on non-localized content types
      const author = await documents<Fixture | null>(ctx.server, AUTHOR_UID, 'findOne', {
        documentId: authorDb.documentId,
        locale: 'en',
      });

      expect(author).toMatchObject(authorDb);
    });
  });
});
