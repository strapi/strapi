import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  documents,
  scaffoldComponent,
  scaffoldContentType,
  stopAllServers,
  type ComponentDefinition,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data } from '@strapi/types';

import { createContentAPIClient, setupApp, type TestApp } from '../../../../helpers';
import { asRq, type Rq } from '../../utils/rq';

const article: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'article',
  pluralName: 'articles',
  displayName: 'Article',
  draftAndPublish: true,
  attributes: {
    title: {
      type: 'string',
    },
  },
};

const category: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'category',
  pluralName: 'categories',
  displayName: 'Category',
  attributes: {
    dz: {
      type: 'dynamiczone',
      components: ['default.component-with-relation'],
    },
  },
};
const componentWithOneToManyRelation: ComponentDefinition = {
  uid: 'default.component-with-relation',
  displayName: 'component-with-relation',
  attributes: {
    name: {
      type: 'string',
    },
    articles: {
      type: 'relation',
      relation: 'oneToMany',
      target: 'api::article.article',
    },
  },
};

let ctx: TestApp;
let rq: Rq;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'document-service-dp-dz-component-relation',
    scaffold(app) {
      scaffoldContentType(app, article);
      scaffoldComponent(app, componentWithOneToManyRelation);
      scaffoldContentType(app, category);
    },
    seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
  });

  rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));

  const article1 = await documents<{ documentId: Data.DocumentID }>(
    ctx.server,
    'api::article.article',
    'create',
    {
      data: {
        title: 'Article 1',
      },
    }
  );

  await documents(ctx.server, 'api::article.article', 'publish', {
    documentId: article1.documentId,
  });

  await documents(ctx.server, 'api::category.category', 'create', {
    data: {
      dz: [
        {
          __component: 'default.component-with-relation',
          articles: [article1.documentId],
          name: 'TEST DZ',
        },
      ],
    },
  });
});

afterAll(stopAllServers);

describe('Dynamic zone with component containing relation', () => {
  it('returns only published documents', async () => {
    const { body } = await rq({
      method: 'GET',
      url: `/categories`,
      qs: {
        populate: {
          dz: {
            on: {
              'default.component-with-relation': {
                populate: '*',
              },
            },
          },
        },
      },
    });

    expect(body.data[0].dz[0].articles.length).toBe(1);
    expect(
      body.data[0].dz[0].articles.every((article: { publishedAt: unknown }) => article.publishedAt)
    ).toBe(true);
  });
});
