import type { UID } from '@strapi/types';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { documents, queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { STAGE_MODEL_UID, WORKFLOW_MODEL_UID } from './constants';
import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';

const articleUid: UID.ContentType = 'api::article.article';
const localized = { i18n: { localized: true } };

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'rw-homepage',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'article',
        draftAndPublish: true,
        pluginOptions: localized,
        attributes: {
          title: { type: 'string', pluginOptions: localized },
          content: { type: 'blocks', pluginOptions: localized },
        },
      });
    },
  });
});

afterAll(stopAllServers);

/**
 * Testing the Homepage API endpoints of the Review Workflows package.
 */
describeIfFeature(
  'review-workflows',
  () => ctx?.server,
  'Review Workflows Homepage API',
  () => {
    let rq: Awaited<ReturnType<typeof createAdminClient>>;
    let defaultStage: any;
    let secondStage: any;
    let testWorkflow: any;

    beforeAll(async () => {
      rq = await createAdminClient(ctx.server, SUPER_ADMIN);

      defaultStage = await queryDb(ctx.server, STAGE_MODEL_UID, 'create', {
        data: { name: 'Stage' },
      });
      secondStage = await queryDb(ctx.server, STAGE_MODEL_UID, 'create', {
        data: { name: 'Stage 2' },
      });
      testWorkflow = await queryDb(ctx.server, WORKFLOW_MODEL_UID, 'create', {
        data: {
          contentTypes: [],
          name: 'workflow',
          stages: [defaultStage.id, secondStage.id],
        },
      });
    });

    /**
     * GET /review-workflows/homepage/recently-assigned-documents
     * - Used to display the list of recently assigned documents in a widget on the Homepage.
     */
    test('get the list of recently assigned documents', async () => {
      // Assign the article model to the review workflow
      await rq.put(`/review-workflows/workflows/${testWorkflow.id}?populate=*`, {
        body: { data: { contentTypes: [articleUid] } },
      });

      // Create an article
      const article = await documents<{ documentId: string }>(ctx.server, articleUid, 'create', {
        data: {
          title: 'The mitochondria is the powerhouse of the cell',
        },
      });

      // Calling the endpoint before assigning the article to the user
      const responseBefore = await rq.get('/review-workflows/homepage/recently-assigned-documents');
      // Should return an empty list
      expect(responseBefore.status).toBe(200);
      expect(responseBefore.body.data).toHaveLength(0);

      // Assign the article to the current user
      await rq.put(
        `/review-workflows/content-manager/collection-types/${articleUid}/${article.documentId}/assignee`,
        { body: { data: { id: rq.user.id } } }
      );

      // Calling the endpoint again
      const responseUpdated = await rq.get(
        '/review-workflows/homepage/recently-assigned-documents'
      );

      // Should now return a list with the assigned article
      expect(responseUpdated.status).toBe(200);
      expect(responseUpdated.body.data).toHaveLength(1);
      expect(responseUpdated.body.data[0].title).toBe(
        'The mitochondria is the powerhouse of the cell'
      );
    });

    test('returns a null stage for an assigned document whose workflow was deleted', async () => {
      // The article from the previous test is still assigned to the current user
      const deleteResponse = await rq.delete(`/review-workflows/workflows/${testWorkflow.id}`);
      expect(deleteResponse.status).toBe(200);

      const response = await rq.get('/review-workflows/homepage/recently-assigned-documents');

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveLength(1);
      expect(response.body.data[0].strapi_stage).toBeNull();
    });
  }
);
