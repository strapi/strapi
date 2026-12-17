import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldContentType,
  scaffoldDependency,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createClient, setupApp, type Client, type TestApp } from '../../helpers';

const TAG_UID: UID.ContentType = 'api::tag.tag';
const ARTICLE_UID: UID.ContentType = 'api::article.article';

type Row = { id: Data.ID; documentId: Data.DocumentID };

let ctx: TestApp;
let client: Client;

const createPublishedTag = async (name: string) => {
  const published = await documents<Row>(ctx.server, TAG_UID, 'create', {
    data: { name },
    status: 'published',
  });
  const draft = await queryDb<Row>(ctx.server, TAG_UID, 'findOne', {
    where: { documentId: published.documentId, publishedAt: null },
  });

  return { published, draft };
};

const getDraftArticleTags = async (documentId: Data.DocumentID) => {
  const row = await queryDb<{ tags: Row[] }>(ctx.server, ARTICLE_UID, 'findOne', {
    where: { documentId, publishedAt: null },
    populate: ['tags'],
  });

  return row.tags.map((tag) => tag.id);
};

describe('GraphQL relations given by entry id', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-relations-entry-id',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldContentType(app, {
          singularName: 'tag',
          draftAndPublish: true,
          attributes: { name: { type: 'string' } },
        });
        scaffoldContentType(app, {
          singularName: 'article',
          draftAndPublish: true,
          attributes: {
            title: { type: 'string' },
            tags: { type: 'relation', relation: 'manyToMany', target: TAG_UID },
          },
        });
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });

    client = createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
  });

  afterAll(stopAllServers);

  test('a draft given a published id links the draft entry', async () => {
    const tag = await createPublishedTag('Published');

    const { status, body } = await client.post('/graphql', {
      body: {
        query: /* GraphQL */ `
          mutation createArticle($data: ArticleInput!) {
            createArticle(data: $data, status: DRAFT) {
              documentId
            }
          }
        `,
        variables: { data: { title: 'Article', tags: [String(tag.published.id)] } },
      },
    });

    expect(status).toBe(200);
    expect(body.errors).toBeUndefined();
    expect(await getDraftArticleTags(body.data.createArticle.documentId)).toEqual([tag.draft.id]);
  });
});
