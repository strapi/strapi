// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documents, stopAllServers } from '@strapi/tests-shared';

import type { Fixture } from '../utils/fixtures';
import resources from './resources/article-query';
import {
  ARTICLE_UID,
  createDbHelpers,
  setupDocumentServiceApp,
  type DocumentServiceApp,
} from './utils';

let ctx: DocumentServiceApp;
const { findArticleDb } = createDbHelpers(() => ctx.server);

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({ name: 'document-service-find-first', resources });
});

afterAll(stopAllServers);

describe('Document Service', () => {
  describe('FindFirst', () => {
    it('find first document with defaults', async () => {
      const articleDb = (await findArticleDb({ title: 'Article1-Draft-EN' }))!;

      const article = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findFirst', {});

      expect(article).not.toBeNull();
      expect(article).toMatchObject(articleDb);
    });

    it('find first document in dutch', async () => {
      const articleDb = (await findArticleDb({ title: 'Article1-Draft-NL' }))!;

      const article = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findFirst', {
        locale: 'nl',
        filters: {
          title: { $startsWith: 'Article1' },
        },
      });

      expect(article).toMatchObject(articleDb);
    });

    it('find one published document', async () => {
      const article = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findFirst', {
        status: 'published',
      });

      expect(article).toMatchObject({
        publishedAt: expect.any(String),
      });
    });

    it('find first draft document', async () => {
      const article = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findFirst', {
        status: 'draft',
      });

      expect(article).toMatchObject({
        publishedAt: null,
      });
    });
  });
});
