import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  scaffoldDependency,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createClient, setupApp, type Response, type TestApp } from '../../helpers';

const authorUID: UID.ContentType = 'api::author.author';
const categoryUID: UID.ContentType = 'api::category.category';
const articleUID: UID.ContentType = 'api::article.article';

let ctx: TestApp;
let graphqlQuery: (body: {
  query: string;
  variables?: Record<string, unknown>;
}) => Promise<{ statusCode: number; body: Response['body'] }>;

describe('Test Graphql custom resolvers returning Document Service results', () => {
  const data: { article?: { documentId: Data.DocumentID } } = {};

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-custom-resolver-dp-relations',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldContentType(app, {
          singularName: 'author',
          pluralName: 'authors',
          displayName: 'Author',
          draftAndPublish: true,
          attributes: {
            name: { type: 'string' },
          },
        });
        scaffoldContentType(app, {
          singularName: 'category',
          pluralName: 'categories',
          displayName: 'Category',
          draftAndPublish: false,
          attributes: {
            name: { type: 'string' },
          },
        });
        scaffoldContentType(app, {
          singularName: 'article',
          pluralName: 'articles',
          displayName: 'Article',
          draftAndPublish: true,
          attributes: {
            title: { type: 'string' },
            author: {
              type: 'relation',
              relation: 'manyToOne',
              target: authorUID,
            },
            category: {
              type: 'relation',
              relation: 'manyToOne',
              target: categoryUID,
            },
          },
        });
        scaffoldServerScript(app, path.join(__dirname, 'server/custom-resolver-dp-relations.js'));
      },
      seed: {
        entries: [
          { uid: authorUID, data: { name: 'Alice' }, status: 'published', ref: 'author' },
          { uid: categoryUID, data: { name: 'News' }, ref: 'category' },
          {
            uid: articleUID,
            data: { title: 'Hello', author: { $ref: 'author' }, category: { $ref: 'category' } },
            status: 'published',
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

    data.article = ctx.seeded.entries.find((entry) => entry.uid === articleUID);
  });

  afterAll(stopAllServers);

  test('Built-in single query resolves the draft-and-publish relation (control)', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        query Article($documentId: ID!) {
          article(documentId: $documentId) {
            documentId
            title
            author {
              documentId
              name
            }
            category {
              documentId
              name
            }
          }
        }
      `,
      variables: { documentId: data.article?.documentId },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.article.author).not.toBeNull();
    expect(res.body.data.article.category).not.toBeNull();
  });

  test('Custom resolver returning a findFirst() result resolves the draft-and-publish relation', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        query Article($documentId: ID!) {
          articleByDocumentId(documentId: $documentId) {
            documentId
            title
            author {
              documentId
              name
            }
            category {
              documentId
              name
            }
          }
        }
      `,
      variables: { documentId: data.article?.documentId },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.articleByDocumentId.category).not.toBeNull();
    expect(res.body.data.articleByDocumentId.author).not.toBeNull();
  });

  test('Custom resolver returning a findMany() result with explicit populate resolves the draft-and-publish relation', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        {
          allArticles {
            data {
              documentId
              title
              author {
                documentId
                name
              }
              category {
                documentId
                name
              }
            }
          }
        }
      `,
    });

    expect(res.statusCode).toBe(200);
    const article = res.body.data.allArticles.data.find(
      (a: { documentId: Data.DocumentID }) => a.documentId === data.article?.documentId
    );
    expect(article.category).not.toBeNull();
    expect(article.author).not.toBeNull();
  });
});
