import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  scaffoldDependency,
  scaffoldPlugin,
  stopAllServers,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import {
  createClient,
  request,
  setupApp,
  type Client,
  type Response,
  type TestApp,
} from '../../helpers';

const ARTICLE_UID: UID.ContentType = 'api::pagination-article.pagination-article';

let ctx: TestApp;
let rq: Client;

const articles = [
  { title: 'Article 1' },
  { title: 'Article 2' },
  { title: 'Article 3' },
  { title: 'Article 4' },
];

const findArticles = (pagination: Record<string, unknown>) => {
  return rq.post('/graphql', {
    body: {
      query: /* GraphQL */ `
        query FindPaginationArticles($pagination: PaginationArg) {
          paginationArticles_connection(pagination: $pagination) {
            data {
              attributes {
                title
              }
            }
            meta {
              pagination {
                page
                pageSize
                pageCount
                total
              }
            }
          }
        }
      `,
      variables: { pagination },
    },
  });
};

describe('GraphQL pagination defaults', () => {
  const startStrapi = async (
    name: string,
    { defaultLimit, maxLimit }: { defaultLimit: number; maxLimit: number }
  ) => {
    ctx = await setupApp({
      name,
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldPlugin(app, 'graphql', { config: { defaultLimit, maxLimit } });
        scaffoldContentType(app, {
          singularName: 'pagination-article',
          pluralName: 'pagination-articles',
          displayName: 'Pagination Article',
          attributes: {
            title: {
              type: 'string',
            },
          },
        });
      },
      seed: {
        entries: articles.map((data) => ({ uid: ARTICLE_UID, data })),
        apiTokens: [{ name: 'full', type: 'full-access' }],
      },
      env: { STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE: 'true' },
    });
    rq = createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });

    const config = async (path: string) =>
      (await request(ctx.server, `/api/tests/config?path=${path}`)).body.value;
    expect(await config('plugin::graphql.defaultLimit')).toBe(defaultLimit);
    expect(await config('plugin::graphql.maxLimit')).toBe(maxLimit);
  };

  const expectSecondPage = (res: Response) => {
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: {
        paginationArticles_connection: {
          data: [{ attributes: articles[2] }, { attributes: articles[3] }],
          meta: {
            pagination: {
              page: 2,
              pageSize: 2,
              pageCount: 2,
              total: 4,
            },
          },
        },
      },
    });
  };

  describe('without a maxLimit', () => {
    beforeAll(async () => {
      await startStrapi('graphql-pagination-no-max-limit', { defaultLimit: 2, maxLimit: -1 });
    });

    afterAll(stopAllServers);

    test('uses configured defaultLimit when pageSize is omitted', async () => {
      expectSecondPage(await findArticles({ page: 2 }));
    });
  });

  describe('when defaultLimit exceeds maxLimit', () => {
    beforeAll(async () => {
      await startStrapi('graphql-pagination-capped-limit', { defaultLimit: 3, maxLimit: 2 });
    });

    afterAll(stopAllServers);

    test('uses configured defaultLimit when nullable pageSize is null', async () => {
      expectSecondPage(await findArticles({ page: 2, pageSize: null }));
    });

    test('uses capped defaultLimit to calculate the page offset', async () => {
      expectSecondPage(await findArticles({ page: 2 }));
    });
  });
});
