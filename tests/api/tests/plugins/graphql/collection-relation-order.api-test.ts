/**
 * GraphQL collection-type manyToMany relation order with pagination (issue #26577).
 *
 * GraphQL SortArg defaults to `[]`; meaningless sort must not override join-table connect order.
 * Explicit meaningful sort must still win (no breaking change).
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, scaffoldDependency, stopAllServers } from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createClient, setupApp, type Response, type TestApp } from '../../helpers';

const categoryUID: UID.ContentType = 'api::category.category';
const articleUID: UID.ContentType = 'api::article.article';

const CONNECT_ORDER = ['Gamma', 'Alpha', 'Beta'];

const categoryNamesFromList = (items: Array<{ name?: string; attributes?: { name?: string } }>) =>
  items.map((item) => item.name ?? item.attributes?.name);

let ctx: TestApp;
let graphqlQuery: (body: {
  query: string;
  variables?: Record<string, unknown>;
}) => Promise<{ statusCode: number; body: Response['body'] }>;

describe('GraphQL collection relation order (issue #26577)', () => {
  let articleDocumentId: Data.DocumentID | undefined;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-collection-relation-order',
      env: { STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE: 'true' },
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldContentType(app, {
          kind: 'collectionType',
          collectionName: 'articles',
          singularName: 'article',
          pluralName: 'articles',
          displayName: 'Article',
          attributes: {
            title: { type: 'string' },
            categories: {
              type: 'relation',
              relation: 'manyToMany',
              target: categoryUID,
              mappedBy: 'articles',
            },
          },
        });
        scaffoldContentType(app, {
          kind: 'collectionType',
          collectionName: 'categories',
          singularName: 'category',
          pluralName: 'categories',
          displayName: 'Category',
          attributes: {
            name: { type: 'string' },
            articles: {
              type: 'relation',
              relation: 'manyToMany',
              target: articleUID,
              inversedBy: 'categories',
            },
          },
        });
      },
      seed: {
        entries: [
          ...['Alpha', 'Beta', 'Gamma'].map((name) => ({
            uid: categoryUID,
            data: { name },
            ref: name,
          })),
          {
            uid: articleUID,
            data: {
              title: 'Order test article',
              categories: [{ $ref: 'Gamma' }, { $ref: 'Alpha' }, { $ref: 'Beta' }],
            },
          },
        ],
        apiTokens: [{ name: 'full-access', type: 'full-access' }],
      },
    });

    const client = createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
    graphqlQuery = async (body) => {
      const res = await client.post('/graphql', { body });
      return { statusCode: res.status, body: res.body };
    };

    articleDocumentId = ctx.seeded.entries.find((entry) => entry.uid === articleUID)?.documentId;
  });

  afterAll(stopAllServers);

  test('returns manyToMany relations in connect order without pagination', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        query ($documentId: ID!) {
          article(documentId: $documentId) {
            data {
              attributes {
                categories {
                  name
                }
              }
            }
          }
        }
      `,
      variables: { documentId: articleDocumentId },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.errors).toBeUndefined();

    const categories = res.body.data.article.data.attributes.categories;

    expect(categoryNamesFromList(categories)).toEqual(CONNECT_ORDER);
  });

  test('returns manyToMany relations in connect order with pagination', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        query ($documentId: ID!) {
          article(documentId: $documentId) {
            data {
              attributes {
                categories(pagination: { page: 1, pageSize: 10 }) {
                  name
                }
              }
            }
          }
        }
      `,
      variables: { documentId: articleDocumentId },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.errors).toBeUndefined();

    const categories = res.body.data.article.data.attributes.categories;

    expect(categoryNamesFromList(categories)).toEqual(CONNECT_ORDER);
  });

  test('returns manyToMany relations in connect order when sort is explicitly empty with pagination', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        query ($documentId: ID!) {
          article(documentId: $documentId) {
            data {
              attributes {
                categories(sort: [], pagination: { page: 1, pageSize: 10 }) {
                  name
                }
              }
            }
          }
        }
      `,
      variables: { documentId: articleDocumentId },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.errors).toBeUndefined();

    const categories = res.body.data.article.data.attributes.categories;

    expect(categoryNamesFromList(categories)).toEqual(CONNECT_ORDER);
  });

  test('returns manyToMany relations in connect order via _connection with pagination', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        query ($documentId: ID!) {
          article(documentId: $documentId) {
            data {
              attributes {
                categories_connection(pagination: { page: 1, pageSize: 10 }) {
                  nodes {
                    name
                  }
                }
              }
            }
          }
        }
      `,
      variables: { documentId: articleDocumentId },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.errors).toBeUndefined();

    const nodes = res.body.data.article.data.attributes.categories_connection.nodes;

    expect(categoryNamesFromList(nodes)).toEqual(CONNECT_ORDER);
  });

  test('paginates manyToMany relations in connect order across pages', async () => {
    const page1 = await graphqlQuery({
      query: /* GraphQL */ `
        query ($documentId: ID!) {
          article(documentId: $documentId) {
            data {
              attributes {
                categories(pagination: { page: 1, pageSize: 2 }) {
                  name
                }
              }
            }
          }
        }
      `,
      variables: { documentId: articleDocumentId },
    });

    const page2 = await graphqlQuery({
      query: /* GraphQL */ `
        query ($documentId: ID!) {
          article(documentId: $documentId) {
            data {
              attributes {
                categories(pagination: { page: 2, pageSize: 2 }) {
                  name
                }
              }
            }
          }
        }
      `,
      variables: { documentId: articleDocumentId },
    });

    expect(page1.statusCode).toBe(200);
    expect(page1.body.errors).toBeUndefined();
    expect(page2.statusCode).toBe(200);
    expect(page2.body.errors).toBeUndefined();

    const page1Names = categoryNamesFromList(page1.body.data.article.data.attributes.categories);
    const page2Names = categoryNamesFromList(page2.body.data.article.data.attributes.categories);

    expect(page1Names).toEqual(['Gamma', 'Alpha']);
    expect(page2Names).toEqual(['Beta']);
    expect([...page1Names, ...page2Names]).toEqual(CONNECT_ORDER);
  });

  test('applies explicit sort on manyToMany relations with pagination', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        query ($documentId: ID!) {
          article(documentId: $documentId) {
            data {
              attributes {
                categories(sort: ["name:asc"], pagination: { page: 1, pageSize: 10 }) {
                  name
                }
              }
            }
          }
        }
      `,
      variables: { documentId: articleDocumentId },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.errors).toBeUndefined();

    const categories = res.body.data.article.data.attributes.categories;

    expect(categoryNamesFromList(categories)).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  test('applies explicit descending sort on manyToMany relations with pagination', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        query ($documentId: ID!) {
          article(documentId: $documentId) {
            data {
              attributes {
                categories(sort: ["name:desc"], pagination: { page: 1, pageSize: 10 }) {
                  name
                }
              }
            }
          }
        }
      `,
      variables: { documentId: articleDocumentId },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.errors).toBeUndefined();

    const categories = res.body.data.article.data.attributes.categories;

    expect(categoryNamesFromList(categories)).toEqual(['Gamma', 'Beta', 'Alpha']);
  });
});
