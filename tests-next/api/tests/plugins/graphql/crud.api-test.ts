import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  scaffoldContentType,
  scaffoldDependency,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import {
  createClient,
  setupApp,
  type Client,
  type Method,
  type Response,
  type TestApp,
} from '../../helpers';

const postUID: UID.ContentType = 'api::post.post';

type PostPayload = { name: string; bigint: number; nullable: string | null; category: string };

type GraphqlEntry = { documentId: Data.DocumentID; attributes: Record<string, unknown> };

type Rq = (options: {
  url: string;
  method?: Method;
  body?: unknown;
  qs?: Record<string, unknown>;
}) => Promise<{ statusCode: number; body: Response['body'] }>;

const omit = (value: object, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));

let ctx: TestApp;
let rq: Rq;
let graphqlQuery: (body: { query: string; variables?: Record<string, unknown> }) => ReturnType<Rq>;

const asRq =
  (client: Client): Rq =>
  async ({ url, method = 'GET', body, qs }) => {
    const res = await client.request(url, {
      method,
      body,
      query: qs,
      // Apollo's CSRF prevention refuses a GET without a non-simple content type
      headers: { 'content-type': 'application/json' },
    });
    return { statusCode: res.status, body: res.body };
  };

describe('Test Graphql API End to End', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-crud',
      env: { STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE: 'true' },
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldContentType(app, {
          singularName: 'post',
          pluralName: 'posts',
          displayName: 'Post',
          attributes: {
            name: {
              type: 'richtext',
            },
            bigint: {
              type: 'biginteger',
            },
            nullable: {
              type: 'string',
            },
            privateNote: {
              type: 'string',
              private: true,
            },
            category: {
              type: 'enumeration',
              enum: ['BLOG', 'PRODUCT', 'TUTORIALS'],
            },
          },
        });
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });

    rq = asRq(createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));

    graphqlQuery = (body) => {
      return rq({
        url: '/graphql',
        method: 'POST',
        body,
      });
    };
  });

  afterAll(stopAllServers);

  describe('Test CRUD', () => {
    const postsPayload: PostPayload[] = [
      { name: 'post 1', bigint: 1316130638171, nullable: 'value', category: 'BLOG' },
      { name: 'post 2', bigint: 1416130639261, nullable: null, category: 'PRODUCT' },
    ];
    const data: { posts: Array<Record<string, unknown> & { documentId: Data.DocumentID }> } = {
      posts: [],
    };

    test.each(postsPayload)('Create Post %o', async (post) => {
      const input: PostPayload & { privateNote?: string } =
        post.name === 'post 1' ? { ...post, privateNote: 'stored but hidden' } : post;

      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation createPost($data: PostInput!) {
            createPost(data: $data) {
              data {
                documentId
                attributes {
                  name
                  publishedAt
                  bigint
                  nullable
                  category
                }
              }
            }
          }
        `,
        variables: {
          data: input,
        },
      });

      const { body } = res;

      expect(res.statusCode).toBe(200);
      expect(body).toEqual({
        data: {
          createPost: {
            data: {
              documentId: expect.any(String),
              attributes: {
                ...post,
                publishedAt: expect.any(String),
              },
            },
          },
        },
      });

      if (input.privateNote) {
        const createdPost = await queryDb<{ privateNote: string }>(ctx.server, postUID, 'findOne', {
          where: { documentId: body.data.createPost.data.documentId },
        });

        expect(createdPost.privateNote).toBe(input.privateNote);
      }
    });

    test('List posts', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            posts_connection {
              data {
                documentId
                attributes {
                  name
                  bigint
                  nullable
                  category
                }
              }
            }
          }
        `,
      });

      const { body } = res;

      expect(res.statusCode).toBe(200);
      expect(body).toMatchObject({
        data: {
          posts_connection: {
            data: postsPayload.map((entry) => ({
              documentId: expect.any(String),
              attributes: omit(entry, 'documentId'),
            })),
          },
        },
      });

      // assign for later use
      data.posts = res.body.data.posts_connection.data.map(
        ({ documentId, attributes }: GraphqlEntry) => ({
          documentId,
          ...attributes,
        })
      );
    });

    test("Can't list a private field", async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            posts_connection {
              data {
                attributes {
                  name
                  privateNote
                }
              }
            }
          }
        `,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        errors: [
          {
            message: 'Cannot query field "privateNote" on type "Post".',
          },
        ],
      });
    });

    test("Can't filter by a private field", async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          query findPosts($filters: PostFiltersInput) {
            posts_connection(filters: $filters) {
              data {
                attributes {
                  name
                }
              }
            }
          }
        `,
        variables: {
          filters: {
            privateNote: { eq: 'stored but hidden' },
          },
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.errors[0].message).toContain(
        'Field "privateNote" is not defined by type "PostFiltersInput"'
      );
    });

    test('List posts with GET', async () => {
      const graphqlQueryGET = (body: { query: string }) => {
        return rq({
          url: '/graphql',
          method: 'GET',
          qs: body,
        });
      };

      const res = await graphqlQueryGET({
        query: /* GraphQL */ `
          {
            posts: posts_connection {
              data {
                id
                attributes {
                  name
                  bigint
                  nullable
                  category
                }
              }
            }
          }
        `,
      });

      const { body } = res;

      expect(res.statusCode).toBe(200);
      expect(body).toMatchObject({
        data: {
          posts: {
            data: postsPayload.map((entry) => ({
              id: expect.any(String),
              attributes: omit(entry, 'id'),
            })),
          },
        },
      });
    });

    test('List posts with limit', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            posts_connection(pagination: { limit: 1 }) {
              data {
                documentId
                attributes {
                  name
                  bigint
                  nullable
                  category
                }
              }
            }
          }
        `,
      });

      const expectedPost = data.posts[0];

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        data: {
          posts_connection: {
            data: [
              {
                documentId: expectedPost.documentId,
                attributes: omit(expectedPost, 'documentId'),
              },
            ],
          },
        },
      });
    });

    test('List posts with sort', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            posts_connection(sort: "name:desc") {
              data {
                documentId
                attributes {
                  name
                  bigint
                  nullable
                  category
                }
              }
            }
          }
        `,
      });

      const expectedPosts = [...data.posts].reverse().map((entry) => ({
        documentId: expect.any(String),
        attributes: omit(entry, 'documentId'),
      }));

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        data: {
          posts_connection: {
            data: expectedPosts,
          },
        },
      });
    });

    test('List posts with start', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            posts_connection(pagination: { start: 1 }) {
              data {
                documentId
                attributes {
                  name
                  bigint
                  nullable
                  category
                }
              }
            }
          }
        `,
      });

      const expectedPost = data.posts[1];

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        data: {
          posts_connection: {
            data: [
              {
                documentId: expectedPost.documentId,
                attributes: omit(expectedPost, 'documentId'),
              },
            ],
          },
        },
      });
    });

    test('Pagination counts are correct', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            posts_connection(filters: { name: { eq: "post 2" } }) {
              data {
                documentId
                attributes {
                  name
                  bigint
                  nullable
                  category
                }
              }
              meta {
                pagination {
                  total
                  pageSize
                  page
                  pageCount
                }
              }
            }
          }
        `,
      });

      const expectedPost = data.posts[1];

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        data: {
          posts_connection: {
            data: [
              {
                documentId: expectedPost.documentId,
                attributes: omit(expectedPost, 'documentId'),
              },
            ],
            meta: {
              pagination: {
                total: 1,
                pageSize: 10,
                page: 1,
                pageCount: 1,
              },
            },
          },
        },
      });
    });

    // This has not been enabled because it does not seem to work and the v5 docs says the feature is missing, but it should be added
    test.todo(`updatedBy and createdBy are available with populateCreatorFields`);

    test('`updatedBy` is not available', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            posts_connection(start: 1) {
              data {
                documentId
                attributes {
                  name
                  bigint
                  nullable
                  category
                  updatedBy
                }
              }
            }
          }
        `,
      });

      expect(res.statusCode).toBe(400);
    });

    test('`createdBy` is not available', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            posts_connection(start: 1) {
              data {
                documentId
                attributes {
                  name
                  bigint
                  nullable
                  category
                  createdBy
                }
              }
            }
          }
        `,
      });

      expect(res.statusCode).toBe(400);
    });

    test.each<[Record<string, unknown>, PostPayload[]]>([
      [
        {
          name: { eq: 'post 1' },
          bigint: { eq: 1316130638171 },
        },
        [postsPayload[0]],
      ],
      [
        {
          category: { eq: 'BLOG' },
        },
        [postsPayload[0]],
      ],
      [
        {
          name: { not: { eq: 'post 1' } },
          bigint: { not: { eq: 1316130638171 } },
        },
        [postsPayload[1]],
      ],
      [
        {
          category: { eqi: 'Blog' },
        },
        [postsPayload[0]],
      ],
      [
        {
          name: { contains: 'post' },
        },
        postsPayload,
      ],
      [
        {
          category: { contains: 'PRO' },
        },
        [postsPayload[1]],
      ],
      [
        {
          name: { contains: 'post 1' },
        },
        [postsPayload[0]],
      ],
      [
        {
          name: { containsi: 'Post' },
        },
        postsPayload,
      ],
      [
        {
          name: { not: { containsi: 'Post 1' } },
        },
        [postsPayload[1]],
      ],
      [
        {
          name: { in: ['post 1', 'post 2', 'post 3'] },
        },
        postsPayload,
      ],
      [
        {
          name: { not: { in: ['post 2'] } },
        },
        [postsPayload[0]],
      ],
      [
        {
          or: [{ name: { in: ['post 2'] } }, { bigint: { eq: 1316130638171 } }],
        },
        [postsPayload[0], postsPayload[1]],
      ],
      [
        {
          and: [{ or: [{ name: { in: ['post 2'] } }, { bigint: { eq: 1316130638171 } }] }],
        },
        [postsPayload[0], postsPayload[1]],
      ],
      [
        {
          and: [
            {
              or: [
                { name: { in: ['post 2'] } },
                { or: [{ bigint: { eq: 1316130638171 } }, { nullable: { not: { null: true } } }] },
              ],
            },
          ],
        },
        [postsPayload[0], postsPayload[1]],
      ],
    ])('List posts with filters clause %o', async (filters, expected) => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          query findPosts($filters: PostFiltersInput) {
            posts_connection(filters: $filters) {
              data {
                attributes {
                  name
                  bigint
                  nullable
                  category
                }
              }
            }
          }
        `,
        variables: {
          filters,
        },
      });

      expect(res.statusCode).toBe(200);

      const { data: posts }: { data: Array<GraphqlEntry | null> } = res.body.data.posts_connection;

      // same length
      expect(posts.length).toBe(expected.length);

      // all the posts returned are in the expected array
      posts
        .map((post) => post?.attributes)
        .forEach((post) => {
          expect(expected.map((value) => omit(value, 'documentId'))).toEqual(
            expect.arrayContaining([post])
          );
        });

      // all expected values are in the result
      expected.forEach((expectedPost) => {
        expect(posts.map((post) => post?.attributes)).toEqual(
          expect.arrayContaining([omit(expectedPost, 'documentId')])
        );
      });
    });

    test('Get One Post', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          query getPost($documentId: ID!) {
            post(documentId: $documentId) {
              data {
                documentId
                attributes {
                  name
                  bigint
                  nullable
                  category
                }
              }
            }
          }
        `,
        variables: {
          documentId: data.posts[0].documentId,
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        data: {
          post: {
            data: {
              documentId: data.posts[0].documentId,
              attributes: omit(data.posts[0], 'documentId'),
            },
          },
        },
      });
    });

    test('Update Post', async () => {
      const newName = 'new post name';
      const newPrivateNote = 'updated private note';
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation updatePost($documentId: ID!, $data: PostInput!) {
            updatePost(documentId: $documentId, data: $data) {
              data {
                documentId
                attributes {
                  name
                }
              }
            }
          }
        `,
        variables: {
          documentId: data.posts[0].documentId,
          data: {
            name: newName,
            privateNote: newPrivateNote,
          },
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        data: {
          updatePost: {
            data: {
              documentId: data.posts[0].documentId,
              attributes: {
                name: newName,
              },
            },
          },
        },
      });

      const updatedPost = await queryDb<{ privateNote: string }>(ctx.server, postUID, 'findOne', {
        where: { documentId: data.posts[0].documentId },
      });

      expect(updatedPost.privateNote).toBe(newPrivateNote);

      const newPost = res.body.data.updatePost.data;

      data.posts[0] = {
        documentId: newPost.documentId,
        ...newPost.attributes,
      };
    });

    test('Delete Posts', async () => {
      for (const post of data.posts) {
        const res = await graphqlQuery({
          query: /* GraphQL */ `
            mutation deletePost($documentId: ID!) {
              deletePost(documentId: $documentId) {
                documentId
              }
            }
          `,
          variables: {
            documentId: post.documentId,
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({
          data: {
            deletePost: {
              documentId: post.documentId,
            },
          },
        });
      }
    });
  });
});
