import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  scaffoldContentType,
  scaffoldDependency,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createClient, setupApp, type Client, type TestApp } from '../../helpers';

const ARTICLE_UID: UID.ContentType = 'api::article.article';
const CATEGORY_UID: UID.ContentType = 'api::category.category';

let ctx: TestApp;
let rq: Client;

const graphqlQuery = (body: { query: string; variables?: Record<string, unknown> }) =>
  rq.post('/graphql', { body });

// category-1: has both draft and published versions
// category-2: draft only (never published)
const categories = [
  { name: 'Category 1', documentId: 'category-1', publishedAt: null },
  { name: 'Category 1', documentId: 'category-1', publishedAt: new Date() },
  { name: 'Category 2', documentId: 'category-2', publishedAt: null },
];

// article-1: draft only (never published), linked to both categories
// article-2: has both draft and published versions, linked to both categories
const articles = (categoryFixtures: Array<{ id: Data.ID }>) => {
  const categoryIds = categoryFixtures.map((c) => c.id);

  return [
    { title: 'Article 1', documentId: 'article-1', publishedAt: null, categories: categoryIds },
    { title: 'Article 2', documentId: 'article-2', publishedAt: null, categories: categoryIds },
    {
      title: 'Article 2',
      documentId: 'article-2',
      publishedAt: new Date(),
      categories: categoryIds,
    },
  ];
};

describe('Test Graphql hasPublishedVersion filter', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-has-published-version',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldContentType(app, {
          singularName: 'article',
          pluralName: 'articles',
          displayName: 'Article',
          draftAndPublish: true,
          attributes: {
            title: {
              type: 'string',
            },
            categories: {
              type: 'relation',
              relation: 'manyToMany',
              target: CATEGORY_UID,
              mappedBy: 'articles',
            },
          },
        });
        scaffoldContentType(app, {
          singularName: 'category',
          pluralName: 'categories',
          displayName: 'Category',
          draftAndPublish: true,
          attributes: {
            name: {
              type: 'string',
            },
            articles: {
              type: 'relation',
              relation: 'manyToMany',
              target: ARTICLE_UID,
              inversedBy: 'categories',
            },
          },
        });
      },
      seed: { apiTokens: [{ name: 'full', type: 'full-access' }] },
    });

    const categoryFixtures: Array<{ id: Data.ID }> = [];
    for (const data of categories) {
      categoryFixtures.push(await queryDb(ctx.server, CATEGORY_UID, 'create', { data }));
    }
    for (const data of articles(categoryFixtures)) {
      await queryDb(ctx.server, ARTICLE_UID, 'create', { data });
    }

    rq = createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
  });

  afterAll(stopAllServers);

  test('hasPublishedVersion: false returns only never-published drafts', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        {
          articles(status: DRAFT, hasPublishedVersion: false) {
            documentId
            title
          }
        }
      `,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.articles).toHaveLength(1);
    expect(res.body.data.articles[0].documentId).toBe('article-1');
    expect(res.body.data.articles[0].title).toBe('Article 1');
  });

  test('hasPublishedVersion: true returns only drafts that have a published version', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        {
          articles(status: DRAFT, hasPublishedVersion: true) {
            documentId
            title
          }
        }
      `,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.articles).toHaveLength(1);
    expect(res.body.data.articles[0].documentId).toBe('article-2');
    expect(res.body.data.articles[0].title).toBe('Article 2');
  });

  test('Omitting hasPublishedVersion returns all drafts', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        {
          articles(status: DRAFT) {
            documentId
            title
          }
        }
      `,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.articles).toHaveLength(2);

    const documentIds = res.body.data.articles
      .map((a: { documentId: Data.DocumentID }) => a.documentId)
      .sort();
    expect(documentIds).toEqual(['article-1', 'article-2']);
  });

  test('hasPublishedVersion works with _connection query', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        {
          articles_connection(status: DRAFT, hasPublishedVersion: false) {
            nodes {
              documentId
              title
            }
            pageInfo {
              total
            }
          }
        }
      `,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.articles_connection.nodes).toHaveLength(1);
    expect(res.body.data.articles_connection.nodes[0].documentId).toBe('article-1');
    expect(res.body.data.articles_connection.pageInfo.total).toBe(1);
  });

  test('hasPublishedVersion: true cascades into populated relations', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        {
          articles(status: DRAFT, hasPublishedVersion: true) {
            documentId
            categories {
              name
            }
          }
        }
      `,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.articles).toHaveLength(1);
    expect(res.body.data.articles[0].documentId).toBe('article-2');
    expect(res.body.data.articles[0].categories).toEqual([{ name: 'Category 1' }]);
  });

  test('hasPublishedVersion: false cascades into populated relations', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        {
          articles(status: DRAFT, hasPublishedVersion: false) {
            documentId
            categories {
              name
            }
          }
        }
      `,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.articles).toHaveLength(1);
    expect(res.body.data.articles[0].documentId).toBe('article-1');
    expect(res.body.data.articles[0].categories).toEqual([{ name: 'Category 2' }]);
  });

  test('filters and hasPublishedVersion work together in the same query', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        {
          articles_connection(
            status: DRAFT
            hasPublishedVersion: false
            filters: { title: { eq: "Article 1" } }
          ) {
            nodes {
              documentId
              title
            }
            pageInfo {
              total
            }
          }
        }
      `,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.articles_connection.nodes).toHaveLength(1);
    expect(res.body.data.articles_connection.nodes[0].documentId).toBe('article-1');
    expect(res.body.data.articles_connection.nodes[0].title).toBe('Article 1');
    expect(res.body.data.articles_connection.pageInfo.total).toBe(1);
  });
});
