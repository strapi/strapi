import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, scaffoldGraphQL, stopAllServers } from '@strapi/tests-shared';
import type { Data } from '@strapi/types';

import { createClient, setupApp, type Client, type TestApp } from '../../helpers';

let ctx: TestApp;
let rq: Client;
const data: { documentId?: Data.DocumentID } = {};

const graphqlQuery = (body: { query: string; variables?: Record<string, unknown> }) =>
  rq.post('/graphql', {
    body,
    headers: { accept: 'application/graphql-response+json' },
  });

const updateContent = (data: Record<string, unknown>) => {
  return graphqlQuery({
    query: /* GraphQL */ `
      mutation updateHomePage($data: HomePageInput!) {
        updateHomePage(data: $data) {
          data {
            documentId
          }
        }
      }
    `,
    variables: { data },
  });
};

describe('Single type Graphql support', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-single-type',
      scaffold(app) {
        scaffoldGraphQL(app);
        scaffoldContentType(app, {
          singularName: 'home-page',
          pluralName: 'home-pages',
          displayName: 'Homepage',
          kind: 'singleType',
          attributes: {
            title: {
              type: 'string',
            },
          },
        });
      },
      seed: { apiTokens: [{ name: 'full', type: 'full-access' }] },
      env: { STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE: 'true' },
    });

    rq = createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
  });

  afterAll(stopAllServers);

  describe('Queries', () => {
    test('No list available', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            homePages {
              data {
                documentId
              }
            }
          }
        `,
      });

      expect(res.status).toBe(400);
      expect(res.body.errors).toMatchObject(
        expect.arrayContaining([
          expect.objectContaining({
            message: expect.stringMatching('Cannot query field "homePages"'),
          }),
        ])
      );
    });

    test('Access the single type without args', async () => {
      const updateRes = await updateContent({
        title: 'Test',
      });

      expect(updateRes.status).toBe(200);
      expect(updateRes.body.errors).toBeUndefined();

      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            homePage {
              data {
                documentId
                attributes {
                  title
                }
              }
            }
          }
        `,
      });

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({
        homePage: {
          data: {
            documentId: expect.anything(),
            attributes: {
              title: 'Test',
            },
          },
        },
      });

      data.documentId = res.body.data.homePage.data.documentId;
    });
  });

  describe('Mutations', () => {
    test('Cannot create', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation {
            createHomePage(input: { data: { title: "Test" } }) {
              documentId
            }
          }
        `,
      });

      expect(res.status).toBe(400);
      expect(res.body.errors).toMatchObject(
        expect.arrayContaining([
          expect.objectContaining({
            message: expect.stringMatching('Cannot query field "createHomePage"'),
          }),
        ])
      );
    });

    test('update a single type does not require documentId', async () => {
      const updateRes = await graphqlQuery({
        query: /* GraphQL */ `
          mutation updateHomePage($data: HomePageInput!) {
            updateHomePage(data: $data) {
              data {
                documentId
                attributes {
                  title
                }
              }
            }
          }
        `,
        variables: {
          data: {
            title: 'New Title',
          },
        },
      });

      expect(updateRes.status).toBe(200);
      expect(updateRes.body.data).toEqual({
        updateHomePage: {
          data: {
            documentId: data.documentId,
            attributes: {
              title: 'New Title',
            },
          },
        },
      });

      const getRes = await graphqlQuery({
        query: /* GraphQL */ `
          {
            homePage {
              data {
                documentId
                attributes {
                  title
                }
              }
            }
          }
        `,
      });

      expect(getRes.status).toBe(200);
      expect(getRes.body.data).toEqual({
        homePage: {
          data: {
            documentId: data.documentId,
            attributes: {
              title: 'New Title',
            },
          },
        },
      });
    });

    test('Can delete without params', async () => {
      const deleteRes = await graphqlQuery({
        query: /* GraphQL */ `
          mutation {
            deleteHomePage {
              documentId
            }
          }
        `,
      });

      expect(deleteRes.status).toBe(200);
      expect(deleteRes.body.data).toEqual({
        deleteHomePage: {
          documentId: data.documentId,
        },
      });

      const getRes = await graphqlQuery({
        query: /* GraphQL */ `
          {
            homePage {
              data {
                documentId
                attributes {
                  title
                }
              }
            }
          }
        `,
      });

      expect(getRes.status).toBe(200);
      expect(getRes.body.data).toEqual({
        homePage: null,
      });
    });
  });
});
