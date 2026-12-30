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
      name: 'graphql-field-date',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldContentType(app, {
          singularName: 'post',
          pluralName: 'posts',
          displayName: 'Post',
          attributes: {
            myDate: {
              type: 'date',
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

  describe('GraphQL - Date field', () => {
    test.each(['2022-03-17', null])('Can create an entity with date equals: %s', async (value) => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation createPost($data: PostInput!) {
            createPost(data: $data) {
              data {
                attributes {
                  myDate
                }
              }
            }
          }
        `,
        variables: {
          data: {
            myDate: value,
          },
        },
      });

      const { body } = res;

      expect(res.status).toBe(200);
      expect(body).toEqual({
        data: {
          createPost: {
            data: {
              attributes: { myDate: value },
            },
          },
        },
      });
    });

    test.each(['2022-03-17T15:06:57.878Z', {}, [], 'something'])(
      'Cannot create an entity with date equals: %s',
      async (value) => {
        const res = await graphqlQuery({
          query: /* GraphQL */ `
            mutation createPost($data: PostInput!) {
              createPost(data: $data) {
                data {
                  attributes {
                    myDate
                  }
                }
              }
            }
          `,
          variables: {
            data: {
              myDate: value,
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

    test.each(['2022-03-17'])('Can filter query with date: %s', async (value) => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          query posts($myDate: Date!) {
            posts_connection(filters: { myDate: { gt: $myDate } }) {
              data {
                attributes {
                  myDate
                }
              }
            }
          }
        `,
        variables: {
          myDate: value,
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
