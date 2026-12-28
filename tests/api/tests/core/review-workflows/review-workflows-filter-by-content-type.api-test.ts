import type { UID } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { WORKFLOW_MODEL_UID, STAGE_MODEL_UID } from './constants';
import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

const baseWorkflow = {
  name: 'testWorkflow',
  stages: [{ name: 'Todo' }, { name: 'Done' }],
};

const productUID: UID.ContentType = 'api::product.product';

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'rw-filter-by-content-type',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'product',
        draftAndPublish: true,
        attributes: { name: { type: 'string' } },
      });
    },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'review-workflows',
  () => ctx?.server,
  'Review workflows - Filter by content type',
  () => {
    let rq: Client;

    const createWorkflow = async (data: Record<string, unknown>) => {
      const name = `workflow-${Math.random().toString(36)}`;
      return rq.post('/review-workflows/workflows?populate=*', {
        body: { data: { ...baseWorkflow, name, ...data } },
      });
    };

    // getWorkflowContentTypeFilter (review-workflows utils), from the database of the run:
    // SQLite has no $jsonSupersetOf.
    const contentTypeFilter = (contentTypeUID: string) =>
      ctx.database.client === 'sqlite'
        ? { $contains: `"${contentTypeUID}"` }
        : { $jsonSupersetOf: JSON.stringify([contentTypeUID]) };

    const getWorkflows = async (contentTypeUID: string) => {
      const result = await rq.get('/review-workflows/workflows', {
        query: { filters: { contentTypes: contentTypeFilter(contentTypeUID) } },
      });
      return result.body.data;
    };

    const resetWorkflows = async () => {
      await queryDb(ctx.server, STAGE_MODEL_UID, 'deleteMany', {});
      await queryDb(ctx.server, WORKFLOW_MODEL_UID, 'deleteMany', {});
    };

    beforeAll(async () => {
      rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    });

    describe('Get workflows', () => {
      let workflow1: any;
      let workflow2: any;

      beforeEach(async () => {
        await resetWorkflows();

        const res1 = await createWorkflow({ contentTypes: [] });
        expect(res1.status).toBe(201);
        workflow1 = res1.body.data;

        const res2 = await createWorkflow({ contentTypes: [productUID] });
        expect(res2.status).toBe(201);
        expect(res2.body.data.contentTypes).toEqual([productUID]);
        workflow2 = res2.body.data;
      });

      test('Should list workflows filtered by CT', async () => {
        const workflows = await getWorkflows(productUID);

        expect(workflows).toHaveLength(1);
        expect(workflows[0]).toMatchObject({ id: workflow2.id });
      });

      test('Should list workflows filtered by CT even with similar names (plugin::my-plugin.my-ct and plugin::my-plugin.my-ct2)', async () => {
        await queryDb(ctx.server, WORKFLOW_MODEL_UID, 'update', {
          where: { id: workflow1.id },
          data: { contentTypes: [`${productUID}-2`] },
        });

        const workflows = await getWorkflows(productUID);

        expect(workflows).toHaveLength(1);
        expect(workflows[0]).toMatchObject({ id: workflow2.id });
      });
    });
  }
);
