import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, scaffoldDependency, stopAllServers } from '@strapi/tests-shared';

import { createClient, setupApp, type Client, type TestApp } from '../../../helpers';

let ctx: TestApp;
let rq: Client;

const graphqlQuery = (body: { query: string; variables?: Record<string, unknown> }) =>
  rq.post('/graphql', { body });

describe('Test Graphql API End to End', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-field-datetime',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldContentType(app, {
          singularName: 'post',
          pluralName: 'posts',
          displayName: 'Post',
          attributes: {
            myDatetime: {
              type: 'datetime',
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

  describe('GraphQL - Datetime field', () => {
    test.each(['2022-03-17T15:06:57.000Z', null])(
      'Can create an entity with datetime equals: %s',
      async (value) => {
        const res = await graphqlQuery({
          query: /* GraphQL */ `
            mutation createPost($data: PostInput!) {
              createPost(data: $data) {
                data {
                  attributes {
                    myDatetime
                  }
                }
              }
            }
          `,
          variables: {
            data: {
              myDatetime: value,
            },
          },
        });

        const { body } = res;

        expect(res.status).toBe(200);
        expect(body).toEqual({
          data: {
            createPost: {
              data: {
                attributes: { myDatetime: value },
              },
            },
          },
        });
      }
    );

    test.each(['2022-03-17', {}, [], 'something'])(
      'Cannot create an entity with datetime equals: %s',
      async (value) => {
        const res = await graphqlQuery({
          query: /* GraphQL */ `
            mutation createPost($data: PostInput!) {
              createPost(data: $data) {
                data {
                  attributes {
                    myDatetime
                  }
                }
              }
            }
          `,
          variables: {
            data: {
              myDatetime: value,
            },
          },
        });

        const { body } = res;

        expect(res.status).toBe(400);
        expect(body).toMatchObject({
          errors: [
            {
              extensions: { code: 'BAD_USER_INPUT' },
            },
          ],
        });
      }
    );

    test.each(['2022-03-17T15:06:57.878Z'])('Can filter query with datetime: %s', async (value) => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          query posts($myDatetime: DateTime!) {
            posts_connection(filters: { myDatetime: { gt: $myDatetime } }) {
              data {
                attributes {
                  myDatetime
                }
              }
            }
          }
        `,
        variables: {
          myDatetime: value,
        },
      });

      const { body } = res;

      expect(res.status).toBe(200);
      expect(body).toEqual({
        data: {
          posts_connection: {
            data: [],
          },
        },
      });
    });
  });
});
