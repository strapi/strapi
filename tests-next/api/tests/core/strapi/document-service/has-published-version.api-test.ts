// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldDependency,
  scaffoldPlugin,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data } from '@strapi/types';

import { createClient, createContentAPIClient } from '../../../helpers';
import type { Fixture } from '../utils/fixtures';
import { asRq, type Rq } from '../utils/rq';
import resources from './resources';
import {
  ARTICLE_UID,
  CATEGORY_UID,
  setupDocumentServiceApp,
  type DocumentServiceApp,
} from './utils';

let ctx: DocumentServiceApp;
let rqContent: Rq;
let rqGraphql: Rq;

const findArticles = async (params: Record<string, unknown>) => {
  return documents<Fixture[]>(ctx.server, ARTICLE_UID, 'findMany', { ...params });
};

const countArticles = async (params: Record<string, unknown>) => {
  return documents<number>(ctx.server, ARTICLE_UID, 'count', { ...params });
};

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({
    name: 'document-service-has-published-version',
    resources,
    scaffold(app) {
      scaffoldDependency(app, '@strapi/plugin-graphql');
      scaffoldPlugin(app, 'graphql', { config: { v4CompatibilityMode: true } });
    },
  });
  rqContent = asRq(createContentAPIClient(ctx.server, { token: ctx.token }));
  rqGraphql = asRq(createClient(ctx.server, { token: ctx.token }));
});

afterAll(stopAllServers);

describe('Document Service', () => {
  describe('hasPublishedVersion parameter', () => {
    describe('findMany', () => {
      test('returns only never-published documents when hasPublishedVersion=false', async () => {
        const articles = await findArticles({
          status: 'draft',
          hasPublishedVersion: false,
        });

        expect(articles.length).toBeGreaterThan(0);
        articles.forEach((article) => {
          expect(article.documentId).toBe('Article1');
          expect(article.publishedAt).toBe(null);
        });
      });

      test('returns only drafts of published documents when hasPublishedVersion=true', async () => {
        const articles = await findArticles({
          status: 'draft',
          hasPublishedVersion: true,
        });

        expect(articles.length).toBeGreaterThan(0);
        articles.forEach((article) => {
          expect(article.documentId).toBe('Article2');
          expect(article.publishedAt).toBe(null);
        });
      });

      test('works with string values "true" and "false"', async () => {
        const neverPublished = await findArticles({
          status: 'draft',
          hasPublishedVersion: 'false',
        });

        const hasPublished = await findArticles({
          status: 'draft',
          hasPublishedVersion: 'true',
        });

        expect(neverPublished.length).toBeGreaterThan(0);
        expect(hasPublished.length).toBeGreaterThan(0);

        neverPublished.forEach((article) => {
          expect(article.documentId).toBe('Article1');
        });

        hasPublished.forEach((article) => {
          expect(article.documentId).toBe('Article2');
        });
      });

      test('returns all drafts when hasPublishedVersion is not specified', async () => {
        const allDrafts = await findArticles({
          status: 'draft',
        });

        const documentIds = Array.from(new Set(allDrafts.map((a) => a.documentId)));

        expect(documentIds).toContain('Article1');
        expect(documentIds).toContain('Article2');
      });

      test('works with locale parameter', async () => {
        const articles = await findArticles({
          status: 'draft',
          hasPublishedVersion: false,
          locale: 'nl',
        });

        expect(articles.length).toBe(1);
        expect(articles[0].documentId).toBe('Article1');
        expect(articles[0].locale).toBe('nl');
      });

      test('works with locale="*"', async () => {
        const articles = await findArticles({
          status: 'draft',
          hasPublishedVersion: false,
          locale: '*',
        });

        // Article1 has drafts in en, nl, it
        expect(articles.length).toBe(3);

        const locales = articles.map((a) => a.locale);
        expect(locales).toContain('en');
        expect(locales).toContain('nl');
        expect(locales).toContain('it');
      });
    });

    describe('findFirst', () => {
      test('returns a never-published document when hasPublishedVersion=false', async () => {
        const article = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findFirst', {
          status: 'draft',
          hasPublishedVersion: false,
        });

        expect(article).not.toBeNull();
        expect(article?.documentId).toBe('Article1');
        expect(article?.publishedAt).toBe(null);
      });

      test('returns a draft of a published document when hasPublishedVersion=true', async () => {
        const article = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findFirst', {
          status: 'draft',
          hasPublishedVersion: true,
        });

        expect(article).not.toBeNull();
        expect(article?.documentId).toBe('Article2');
        expect(article?.publishedAt).toBe(null);
      });
    });

    describe('count', () => {
      test('counts only never-published documents when hasPublishedVersion=false', async () => {
        const count = await countArticles({
          status: 'draft',
          hasPublishedVersion: false,
        });

        const articles = await findArticles({
          status: 'draft',
          hasPublishedVersion: false,
        });

        expect(count).toBe(articles.length);
      });

      test('counts only drafts of published documents when hasPublishedVersion=true', async () => {
        const count = await countArticles({
          status: 'draft',
          hasPublishedVersion: true,
        });

        const articles = await findArticles({
          status: 'draft',
          hasPublishedVersion: true,
        });

        expect(count).toBe(articles.length);
      });
    });

    describe('validation', () => {
      test('throws ValidationError for invalid string values', async () => {
        await expect(
          findArticles({
            status: 'draft',
            hasPublishedVersion: 'yes',
          })
        ).rejects.toThrow(
          "Invalid value for 'hasPublishedVersion'. Expected boolean or 'true'/'false' string."
        );
      });

      test('throws ValidationError for numeric values', async () => {
        await expect(
          findArticles({
            status: 'draft',
            hasPublishedVersion: 1,
          })
        ).rejects.toThrow(
          "Invalid value for 'hasPublishedVersion'. Expected boolean or 'true'/'false' string."
        );
      });

      test('throws ValidationError for "0" string', async () => {
        await expect(
          findArticles({
            status: 'draft',
            hasPublishedVersion: '0',
          })
        ).rejects.toThrow(
          "Invalid value for 'hasPublishedVersion'. Expected boolean or 'true'/'false' string."
        );
      });

      test('throws ValidationError for "1" string', async () => {
        await expect(
          findArticles({
            status: 'draft',
            hasPublishedVersion: '1',
          })
        ).rejects.toThrow(
          "Invalid value for 'hasPublishedVersion'. Expected boolean or 'true'/'false' string."
        );
      });

      test('throws ValidationError for empty string', async () => {
        await expect(
          findArticles({
            status: 'draft',
            hasPublishedVersion: '',
          })
        ).rejects.toThrow(
          "Invalid value for 'hasPublishedVersion'. Expected boolean or 'true'/'false' string."
        );
      });

      test('throws ValidationError for array values', async () => {
        await expect(
          findArticles({
            status: 'draft',
            hasPublishedVersion: [true],
          })
        ).rejects.toThrow(
          "Invalid value for 'hasPublishedVersion'. Expected boolean or 'true'/'false' string."
        );
      });

      test('throws ValidationError for object values', async () => {
        await expect(
          findArticles({
            status: 'draft',
            hasPublishedVersion: { value: true },
          })
        ).rejects.toThrow(
          "Invalid value for 'hasPublishedVersion'. Expected boolean or 'true'/'false' string."
        );
      });
    });

    describe('edge cases', () => {
      test('returns empty results for status=published with hasPublishedVersion=false', async () => {
        const articles = await findArticles({
          status: 'published',
          hasPublishedVersion: false,
        });

        expect(articles.length).toBe(0);
      });

      test('works when combined with filters', async () => {
        const articles = await findArticles({
          status: 'draft',
          hasPublishedVersion: false,
          filters: { title: { $contains: 'Article1' } },
        });

        expect(articles.length).toBeGreaterThan(0);
        articles.forEach((article) => {
          expect(article.documentId).toBe('Article1');
          expect(article.title).toContain('Article1');
        });
      });

      test('is not overwritten by documentId filter in findMany', async () => {
        const articles = await findArticles({
          status: 'draft',
          hasPublishedVersion: false,
          filters: { documentId: { $in: ['Article2'] } },
        });

        expect(articles.length).toBe(0);
      });

      test('is not overwritten by documentId in findOne', async () => {
        const article = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findOne', {
          documentId: 'Article2',
          status: 'draft',
          hasPublishedVersion: false,
        });

        expect(article).toBeNull();
      });

      test('is not overwritten by documentId filter in findMany with hasPublishedVersion=true', async () => {
        const articles = await findArticles({
          status: 'draft',
          hasPublishedVersion: true,
          filters: { documentId: { $in: ['Article1'] } },
        });

        expect(articles.length).toBe(0);
      });

      test('is not overwritten by documentId in findOne with hasPublishedVersion=true', async () => {
        const article = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findOne', {
          documentId: 'Article1',
          status: 'draft',
          hasPublishedVersion: true,
        });

        expect(article).toBeNull();
      });

      test('returns document when documentId and hasPublishedVersion are consistent in findOne', async () => {
        const article = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findOne', {
          documentId: 'Article2',
          status: 'draft',
          hasPublishedVersion: true,
        });

        expect(article).not.toBeNull();
        expect(article?.documentId).toBe('Article2');
      });

      test('returns document when documentId filter and hasPublishedVersion are consistent in findMany', async () => {
        const articles = await findArticles({
          status: 'draft',
          hasPublishedVersion: false,
          filters: { documentId: { $in: ['Article1'] } },
        });

        expect(articles.length).toBeGreaterThan(0);
        articles.forEach((article) => {
          expect(article.documentId).toBe('Article1');
        });
      });
    });

    describe('REST API', () => {
      test('GET /api/articles with status=draft&hasPublishedVersion=false returns only never-published documents', async () => {
        const res = await rqContent({
          method: 'GET',
          url: '/articles',
          qs: { status: 'draft', hasPublishedVersion: 'false' },
        });

        expect(res.statusCode).toBe(200);
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBeGreaterThan(0);
        res.body.data.forEach((article: { documentId: Data.DocumentID; publishedAt: unknown }) => {
          expect(article.documentId).toBe('Article1');
          expect(article.publishedAt).toBeNull();
        });
      });

      test('GET /api/articles with status=draft&hasPublishedVersion=true returns only drafts of published documents', async () => {
        const res = await rqContent({
          method: 'GET',
          url: '/articles',
          qs: { status: 'draft', hasPublishedVersion: 'true' },
        });

        expect(res.statusCode).toBe(200);
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBeGreaterThan(0);
        res.body.data.forEach((article: { documentId: Data.DocumentID; publishedAt: unknown }) => {
          expect(article.documentId).toBe('Article2');
          expect(article.publishedAt).toBeNull();
        });
      });

      test('GET /api/articles with invalid hasPublishedVersion returns 400', async () => {
        const res = await rqContent({
          method: 'GET',
          url: '/articles',
          qs: { status: 'draft', hasPublishedVersion: 'invalid' },
        });

        expect(res.statusCode).toBe(400);
      });

      test('GET /api/articles with filters and hasPublishedVersion returns correctly filtered results', async () => {
        const res = await rqContent({
          method: 'GET',
          url: '/articles',
          qs: {
            status: 'draft',
            hasPublishedVersion: 'false',
            'filters[title][$containsi]': 'Article1',
          },
        });

        expect(res.statusCode).toBe(200);
        expect(Array.isArray(res.body.data)).toBe(true);
        res.body.data.forEach((article: { documentId: Data.DocumentID; title?: string }) => {
          expect(article.documentId).toBe('Article1');
          if (article.title) {
            expect(article.title).toContain('Article1');
          }
        });
      });
    });

    describe('GraphQL', () => {
      test('query with status DRAFT and hasPublishedVersion false returns only never-published documents', async () => {
        const res = await rqGraphql({
          method: 'POST',
          url: '/graphql',
          body: {
            query: /* GraphQL */ `
              query {
                articles_connection(status: DRAFT, hasPublishedVersion: false) {
                  data {
                    documentId
                    attributes {
                      publishedAt
                    }
                  }
                }
              }
            `,
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body.errors).toBeUndefined();
        const data = res.body.data?.articles_connection?.data ?? [];
        expect(data.length).toBeGreaterThan(0);
        data.forEach(
          (article: { documentId: Data.DocumentID; attributes: { publishedAt: unknown } }) => {
            expect(article.documentId).toBe('Article1');
            expect(article.attributes.publishedAt).toBeNull();
          }
        );
      });
    });

    // Fixture state: Article1 (never published) → [Cat1], Article2 (published) → []
    // Cat1 & Cat2: both draft-only (never published)
    // Tests are sequential — each mutates state for the next
    describe('populate', () => {
      test('hasPublishedVersion=false cascades into populated relations', async () => {
        const articles = await findArticles({
          status: 'draft',
          hasPublishedVersion: false,
          populate: { categories: true },
        });

        const enArticle = articles.find((a) => a.locale === 'en');
        expect(enArticle).toBeDefined();
        expect(enArticle!.documentId).toBe('Article1');
        expect(enArticle!.categories).toHaveLength(1);
        expect(enArticle!.categories[0].name).toBe('Cat1-EN');
      });

      test('hasPublishedVersion=true cascades — only includes relations with published versions', async () => {
        await documents(ctx.server, CATEGORY_UID, 'publish', { documentId: 'Cat1', locale: 'en' });
        await documents(ctx.server, ARTICLE_UID, 'update', {
          documentId: 'Article2',
          locale: 'en',
          status: 'draft',
          data: { categories: ['Cat1'] },
        });

        const articles = await findArticles({
          status: 'draft',
          hasPublishedVersion: true,
          populate: { categories: true },
        });

        const article2 = articles.find((a) => a.documentId === 'Article2');
        expect(article2).toBeDefined();
        expect(article2!.categories).toHaveLength(1);
        expect(article2!.categories[0].documentId).toBe('Cat1');
      });

      test('filters out populated relations not matching hasPublishedVersion', async () => {
        await documents(ctx.server, ARTICLE_UID, 'update', {
          documentId: 'Article2',
          locale: 'en',
          status: 'draft',
          data: { categories: ['Cat1', 'Cat2'] },
        });

        const articles = await findArticles({
          status: 'draft',
          hasPublishedVersion: true,
          populate: { categories: true },
        });

        const categoryDocIds = articles
          .find((a) => a.documentId === 'Article2')!
          .categories.map((c: Fixture) => c.documentId);
        expect(categoryDocIds).toContain('Cat1');
        expect(categoryDocIds).not.toContain('Cat2');
      });

      test('returns all populated relations when hasPublishedVersion is omitted', async () => {
        const articles = await findArticles({
          status: 'draft',
          populate: { categories: true },
        });

        const categoryDocIds = articles
          .find((a) => a.documentId === 'Article2' && a.locale === 'en')!
          .categories.map((c: Fixture) => c.documentId);
        expect(categoryDocIds).toContain('Cat1');
        expect(categoryDocIds).toContain('Cat2');
      });

      afterAll(async () => {
        await documents(ctx.server, CATEGORY_UID, 'unpublish', {
          documentId: 'Cat1',
          locale: 'en',
        });
        await documents(ctx.server, ARTICLE_UID, 'update', {
          documentId: 'Article2',
          locale: 'en',
          status: 'draft',
          data: { categories: [] },
        });
      });
    });
  });
});
