import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

let ctx: TestApp;
let rq: Rq;

const articleUid: UID.CollectionType = 'api::article.article';
const homepageUid: UID.SingleType = 'api::homepage.homepage';

const article: ContentTypeDefinition = {
  singularName: 'article',
  pluralName: 'articles',
  displayName: 'article',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
  },
};

const homepage: ContentTypeDefinition = {
  kind: 'singleType',
  singularName: 'homepage',
  pluralName: 'homepages',
  displayName: 'homepage',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
    featured: {
      type: 'relation',
      relation: 'manyToMany',
      target: articleUid,
    },
  },
};

const url = `/content-manager/single-types/${homepageUid}`;

describe('Content Manager single types with relations', () => {
  let articleIds: Data.DocumentID[];

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-single-type-relations',
      scaffold(app) {
        scaffoldContentType(app, article);
        scaffoldContentType(app, homepage);
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    articleIds = [];
    for (const title of ['a', 'b', 'c']) {
      const created = await documents<{ documentId: Data.DocumentID }>(
        ctx.server,
        articleUid,
        'create',
        { data: { title } }
      );
      articleIds.push(created.documentId);
    }

    const res = await rq({
      url,
      method: 'PUT',
      body: { title: 'home', featured: { connect: articleIds } },
    });
    expect(res.statusCode).toBe(200);
  });

  afterAll(stopAllServers);

  test('Find returns relation counts, like a collection type', async () => {
    const res = await rq({ url, method: 'GET' });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.featured).toEqual({ count: 3 });
  });
});
