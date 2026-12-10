import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { documents, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

const articleUid: UID.ContentType = 'api::article.article';

const articleModel = {
  displayName: 'Article',
  singularName: 'article',
  pluralName: 'articles',
  draftAndPublish: false,
  attributes: {
    title: {
      type: 'string',
    },
    morph_to_one: {
      type: 'relation',
      relation: 'morphToOne',
    },
    morph_to_many: {
      type: 'relation',
      relation: 'morphToMany',
    },
  },
};

describe('Find Relations - morph-to fields', () => {
  let ctx: TestApp;
  let rq: Rq;
  let articleDocumentId: Data.DocumentID;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-find-relations-morph',
      scaffold(app) {
        scaffoldContentType(app, articleModel);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    const article = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      articleUid,
      'create',
      { data: { title: 'Article' } }
    );
    articleDocumentId = article.documentId;
  });

  afterAll(stopAllServers);

  // A morph-to field has no single target model, so the relation endpoints cannot answer for it
  describe.each(['morph_to_one', 'morph_to_many'])('%s', (field) => {
    const expectedError = {
      data: null,
      error: {
        message: `The relational field ${field} on ${articleUid} has no target model`,
        name: 'ValidationError',
        status: 400,
      },
    };

    test('Find available fails with a validation error', async () => {
      const res = await rq({
        method: 'GET',
        url: `/content-manager/relations/${articleUid}/${field}`,
      });

      expect(res.status).toBe(400);
      expect(res.body).toMatchObject(expectedError);
    });

    test('Find existing fails with a validation error', async () => {
      const res = await rq({
        method: 'GET',
        url: `/content-manager/relations/${articleUid}/${articleDocumentId}/${field}`,
      });

      expect(res.status).toBe(400);
      expect(res.body).toMatchObject(expectedError);
    });
  });
});
