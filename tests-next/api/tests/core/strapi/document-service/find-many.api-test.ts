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
const { findArticlesDb } = createDbHelpers(() => ctx.server);

const findArticles = async (params: Record<string, unknown>) => {
  return documents<Fixture[]>(ctx.server, ARTICLE_UID, 'findMany', { ...params });
};

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({ name: 'document-service-find-many', resources });
});

afterAll(stopAllServers);

describe('Document Service', () => {
  describe('FindMany and Count', () => {
    it('Find many documents should only return drafts by default', async () => {
      const articles = await findArticles({ populate: '*' });

      articles.forEach((article) => {
        expect(article.publishedAt).toBe(null);
      });

      // expect count to be the same as findMany
      const count = await documents<number>(ctx.server, ARTICLE_UID, 'count', {});
      expect(count).toBe(articles.length);
    });

    it('Find documents by name returns default locale and draft version', async () => {
      const params = {
        filters: { title: 'Article1-Draft-EN' },
        populate: '*',
      } as const;

      const articlesDb = await findArticlesDb(params.filters);

      const articles = await findArticles(params);

      // Should return default language (en) and draft version
      expect(articles.length).toBe(1);
      expect(articles).toMatchObject(articlesDb);

      // expect count to be the same as findMany
      const count = await documents<number>(ctx.server, ARTICLE_UID, 'count', params);
      expect(count).toBe(articles.length);
    });

    it('Find documents by name and locale', async () => {
      const params = {
        locale: 'nl',
        filters: { title: 'Article1-Draft-NL' },
        populate: '*',
      } as const;

      // There should not be a nl article called Article1-Draft-EN
      const articles = await findArticles(params);

      // Should return dutch locale and draft version
      expect(articles.length).toBe(1);

      // expect count to be the same as findMany
      const count = await documents<number>(ctx.server, ARTICLE_UID, 'count', params);
      expect(count).toBe(articles.length);
    });

    it('Find dutch documents', async () => {
      const params = {
        locale: 'nl',
        status: 'draft', // 'published' | 'draft'
      } as const;

      const articles = await findArticles(params);

      // Should return default language (en) and draft version
      expect(articles.length).toBeGreaterThan(0);
      // All articles should be in dutch
      articles.forEach((article) => {
        expect(article.locale).toBe('nl');
        expect(article.publishedAt).toBe(null);
      });

      // expect count to be the same as findMany
      const count = await documents<number>(ctx.server, ARTICLE_UID, 'count', params);
      expect(count).toBe(articles.length);
    });

    it('Find published documents', async () => {
      const params = {
        status: 'published',
      } as const;

      const articles = await findArticles(params);

      // Should return default language (en) and draft version
      expect(articles.length).toBeGreaterThan(0);
      // All articles should be published
      articles.forEach((article) => {
        expect(article.publishedAt).not.toBe(null);
      });

      // expect count to be the same as findMany
      const count = await documents<number>(ctx.server, ARTICLE_UID, 'count', params);
      expect(count).toBe(articles.length);
    });

    it('Find draft documents', async () => {
      const params = {
        status: 'draft',
      } as const;

      const articles = await findArticles(params);

      // Should return default language (en) and draft version
      expect(articles.length).toBeGreaterThan(0);
      // All articles should be published
      articles.forEach((article) => {
        expect(article.publishedAt).toBe(null);
      });

      // expect count to be the same as findMany
      const count = await documents<number>(ctx.server, ARTICLE_UID, 'count', params);
      expect(count).toBe(articles.length);
    });

    it('Find all documents with locale="*"', async () => {
      const params = {
        locale: '*',
      } as const;

      const articles = await findArticles(params);

      // Should return articles from all locales
      expect(articles.length).toBeGreaterThan(0);

      // Verify we have articles from different locales
      const locales = [...new Set(articles.map((article) => article.locale))];
      expect(locales.length).toBeGreaterThan(1);

      // expect count to be the same as findMany
      const count = await documents<number>(ctx.server, ARTICLE_UID, 'count', params);
      expect(count).toBe(articles.length);
    });
  });
});
