import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { ERRORS, STAGE_MODEL_UID, WORKFLOW_MODEL_UID } from './constants';
import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

// Lower than the 200 default, and high enough for the 4 stages of the default workflow
const LICENSE_LIMITS = { numberOfWorkflows: 5, stagesPerWorkflow: 5 };

const productUID: UID.ContentType = 'api::product.product';

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'rw-license-limits',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'product',
        draftAndPublish: true,
        attributes: { name: { type: 'string' } },
      });
      scaffoldServerScript(app, path.join(__dirname, 'server/license-limits.js'));
    },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'review-workflows',
  () => ctx?.server,
  'Review workflows license limits',
  () => {
    let rq: Client;

    const createWorkflow = (name: string, stageCount = 1) =>
      rq.post('/review-workflows/workflows', {
        body: {
          data: {
            name,
            stages: Array.from({ length: stageCount }, (_, index) => ({ name: `Stage ${index}` })),
          },
        },
      });

    const updateWorkflow = (id: number, data: Record<string, unknown>) =>
      rq.put(`/review-workflows/workflows/${id}`, { body: { data } });

    const deleteAllWorkflows = async () => {
      await queryDb(ctx.server, STAGE_MODEL_UID, 'deleteMany', {});
      await queryDb(ctx.server, WORKFLOW_MODEL_UID, 'deleteMany', {});
    };

    const countWorkflows = () => queryDb<number>(ctx.server, WORKFLOW_MODEL_UID, 'count');

    beforeAll(async () => {
      await runInServer(ctx.server, 'license-limits', 'setLimits', LICENSE_LIMITS);
      rq = await createAdminClient(ctx.server, SUPER_ADMIN);

      await deleteAllWorkflows();
    });

    test('It rejects a workflow with more stages than the license allows', async () => {
      const res = await createWorkflow('too-many-stages', LICENSE_LIMITS.stagesPerWorkflow + 1);

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe(ERRORS.STAGES_LIMIT);
    });

    describe('At the license workflow limit', () => {
      let workflow: any;

      beforeAll(async () => {
        await deleteAllWorkflows();

        const res = await createWorkflow('within-limit-0', 2);
        expect(res.status).toBe(201);
        workflow = res.body.data;
      });

      test('It creates workflows up to exactly the limit and rejects one more', async () => {
        for (let index = 1; index < LICENSE_LIMITS.numberOfWorkflows; index += 1) {
          const res = await createWorkflow(`within-limit-${index}`);
          expect(res.status).toBe(201);
        }

        expect(await countWorkflows()).toBe(LICENSE_LIMITS.numberOfWorkflows);

        const res = await createWorkflow('above-limit');

        expect(res.status).toBe(400);
        expect(res.body.error.message).toBe(ERRORS.WORKFLOWS_LIMIT);
      });

      test('It updates a workflow', async () => {
        const res = await updateWorkflow(workflow.id, {
          name: 'renamed-at-limit',
          contentTypes: [productUID],
        });

        expect(res.status).toBe(200);
        expect(res.body.data.name).toBe('renamed-at-limit');
      });
    });

    // An instance that created more workflows than its plan allows, while the limit was not enforced
    describe('Above the license workflow limit', () => {
      let workflow: any;
      let otherWorkflow: any;

      beforeAll(async () => {
        await deleteAllWorkflows();

        const res = await createWorkflow('over-limit-0', 2);
        expect(res.status).toBe(201);
        workflow = res.body.data;

        const otherRes = await createWorkflow('over-limit-other', 2);
        expect(otherRes.status).toBe(201);
        otherWorkflow = otherRes.body.data;

        const updateRes = await updateWorkflow(workflow.id, { contentTypes: [productUID] });
        expect(updateRes.status).toBe(200);

        for (let index = 2; index <= LICENSE_LIMITS.numberOfWorkflows; index += 1) {
          await queryDb(ctx.server, WORKFLOW_MODEL_UID, 'create', {
            data: { name: `over-limit-${index}`, contentTypes: [] },
          });
        }

        expect(await countWorkflows()).toBeGreaterThan(LICENSE_LIMITS.numberOfWorkflows);
      });

      test('It changes the stage of an entry', async () => {
        const { body: entry } = await rq.post(`/content-manager/collection-types/${productUID}`, {
          body: { name: 'Product' },
        });
        const secondStage = workflow.stages[1];

        const res = await rq.put(
          `/review-workflows/content-manager/collection-types/${productUID}/${entry.data.documentId}/stage`,
          { body: { data: { id: secondStage.id } } }
        );

        expect(res.status).toBe(200);
        expect(res.body.data.strapi_stage.id).toBe(secondStage.id);
      });

      test('It updates a workflow', async () => {
        const res = await updateWorkflow(workflow.id, { name: 'renamed-over-limit' });

        expect(res.status).toBe(200);
        expect(res.body.data.name).toBe('renamed-over-limit');
      });

      // Moves the entries of the content type to the first stage of the other workflow
      test('It reassigns a content type to another workflow', async () => {
        const res = await updateWorkflow(otherWorkflow.id, { contentTypes: [productUID] });

        expect(res.status).toBe(200);
        expect(res.body.data.contentTypes).toEqual([productUID]);
      });

      // Moves the entries of the deleted stage to the remaining stage
      test('It deletes a stage of a workflow', async () => {
        const [firstStage] = otherWorkflow.stages;

        const res = await updateWorkflow(otherWorkflow.id, {
          stages: [{ id: firstStage.id, name: firstStage.name }],
        });

        expect(res.status).toBe(200);
        expect(res.body.data.stages.map((stage: { id: number }) => stage.id)).toEqual([
          firstStage.id,
        ]);
      });

      test('It rejects a new workflow', async () => {
        const res = await createWorkflow('another-over-limit');

        expect(res.status).toBe(400);
        expect(res.body.error.message).toBe(ERRORS.WORKFLOWS_LIMIT);
      });
    });
  }
);
