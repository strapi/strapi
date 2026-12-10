import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldDependency,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createClient, setupApp, type Response, type TestApp } from '../../helpers';

const pageUID: UID.ContentType = 'api::page.page';

interface Chapter {
  id: Data.ID;
  title: string;
}

let ctx: TestApp;
let graphqlQuery: (body: {
  query: string;
  variables?: Record<string, unknown>;
}) => Promise<{ statusCode: number; body: Response['body'] }>;
let pageDocumentId: Data.DocumentID;

describe('GraphQL repeatable component order (issue #26465)', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-repeatable-component-order',
      env: { STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE: 'true' },
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldComponent(app, {
          uid: 'default.chapter',
          displayName: 'Chapter',
          attributes: {
            title: {
              type: 'string',
            },
          },
        });
        scaffoldContentType(app, {
          singularName: 'page',
          pluralName: 'pages',
          displayName: 'Page',
          attributes: {
            title: {
              type: 'string',
            },
            chapters: {
              type: 'component',
              component: 'default.chapter',
              repeatable: true,
            },
          },
        });
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });

    const client = createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
    graphqlQuery = async (body) => {
      const res = await client.post('/graphql', { body });
      return { statusCode: res.status, body: res.body };
    };

    const page = await documents<{ documentId: Data.DocumentID; chapters: Chapter[] }>(
      ctx.server,
      pageUID,
      'create',
      {
        data: {
          title: 'Test page',
          chapters: [{ title: 'First' }, { title: 'Second' }, { title: 'Third' }],
        },
        populate: { chapters: true },
      }
    );

    pageDocumentId = page.documentId;

    // Deliberate non-creation order (admin reorder): Third, First, Second
    await documents(ctx.server, pageUID, 'update', {
      documentId: pageDocumentId,
      data: {
        chapters: [page.chapters[2], page.chapters[0], page.chapters[1]],
      },
    });
  });

  afterAll(stopAllServers);

  test('returns repeatable components in connect order', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        query getPage($documentId: ID!) {
          page(documentId: $documentId) {
            data {
              attributes {
                chapters {
                  title
                }
              }
            }
          }
        }
      `,
      variables: { documentId: pageDocumentId },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.errors).toBeUndefined();

    const chapters: Array<{ title?: string; attributes?: { title?: string } }> =
      res.body.data.page.data.attributes.chapters;
    const titles = chapters.map((chapter) => chapter.title ?? chapter.attributes?.title);

    expect(titles).toEqual(['Third', 'First', 'Second']);
  });

  test('returns repeatable components in connect order when sort is explicitly empty', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        query getPage($documentId: ID!) {
          page(documentId: $documentId) {
            data {
              attributes {
                chapters(sort: []) {
                  title
                }
              }
            }
          }
        }
      `,
      variables: { documentId: pageDocumentId },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.errors).toBeUndefined();

    const chapters: Array<{ title?: string; attributes?: { title?: string } }> =
      res.body.data.page.data.attributes.chapters;
    const titles = chapters.map((chapter) => chapter.title ?? chapter.attributes?.title);

    expect(titles).toEqual(['Third', 'First', 'Second']);
  });
});
