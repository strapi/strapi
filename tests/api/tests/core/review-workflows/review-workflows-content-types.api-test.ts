import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { WORKFLOW_MODEL_UID, ENTITY_STAGE_ATTRIBUTE } from './constants';
import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

const baseWorkflow = {
  name: 'testWorkflow',
  stages: [{ name: 'Todo' }, { name: 'Done' }],
};

const productUID: UID.ContentType = 'api::product.product';
const articleUID: UID.ContentType = 'api::article.article';
const dogUID: UID.ContentType = 'api::dog.dog';

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'rw-content-types',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'product',
        draftAndPublish: true,
        attributes: { name: { type: 'string' } },
      });
      scaffoldContentType(app, {
        singularName: 'article',
        draftAndPublish: true,
        attributes: { title: { type: 'string' } },
      });
      scaffoldContentType(app, {
        singularName: 'dog',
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
  'Review workflows - Content Types',
  () => {
    let rq: Client;

    const createWorkflow = async (data: Record<string, unknown>) => {
      const name = `workflow-${Math.random().toString(36)}`;
      return rq.post('/review-workflows/workflows?populate=*', {
        body: { data: { ...baseWorkflow, name, ...data } },
      });
    };

    const updateWorkflow = async (id: number, data: Record<string, unknown>) => {
      return rq.put(`/review-workflows/workflows/${id}?populate=stages`, {
        body: { data },
      });
    };

    const deleteWorkflow = async (id: number) => {
      return rq.delete(`/review-workflows/workflows/${id}`);
    };

    const getWorkflow = async (id: number) => {
      const { body } = await rq.get(`/review-workflows/workflows?populate=*`);
      return body.data.find((workflow: { id: number }) => workflow.id === id);
    };

    const createEntry = async (uid: UID.ContentType, data: Record<string, unknown>) => {
      const { body } = await rq.post(`/content-manager/collection-types/${uid}`, { body: data });
      return body.data;
    };

    const findAll = async (uid: UID.ContentType) => {
      const { body } = await rq.get(`/content-manager/collection-types/${uid}`);
      return body;
    };

    beforeAll(async () => {
      rq = await createAdminClient(ctx.server, SUPER_ADMIN);

      // Create products
      await Promise.all([
        createEntry(productUID, { name: 'Product 1' }),
        createEntry(productUID, { name: 'Product 2' }),
      ]);

      // Create articles
      await Promise.all([
        createEntry(articleUID, { title: 'Article 1' }),
        createEntry(articleUID, { title: 'Article 2' }),
      ]);

      // Create dogs
      await Promise.all([
        createEntry(dogUID, { name: 'Dog 1' }),
        createEntry(dogUID, { name: 'Dog 2' }),
      ]);
    });

    describe('Create workflow', () => {
      let workflow1: any;
      let workflow2: any;

      describe('Create workflow and assign content type', () => {
        test('It should create a workflow and assign a content type', async () => {
          const res = await createWorkflow({ name: 'test-workflow', contentTypes: [productUID] });

          expect(res.status).toBe(201);
          expect(res.body.data).toMatchObject({
            name: expect.any(String),
            contentTypes: [productUID],
          });
          workflow1 = res.body.data;
        });

        test('All product entities should have the first stage', async () => {
          const products = await findAll(productUID);

          expect(products.results).toHaveLength(2);
          for (const product of products.results) {
            expect(product[ENTITY_STAGE_ATTRIBUTE].id).toBe(workflow1.stages[0].id);
          }
        });
      });

      describe('Create workflow and steal content type from another workflow', () => {
        test('It should create workflow stealing content type from another', async () => {
          const res = await createWorkflow({
            contentTypes: [productUID],
            stages: [{ name: 'Review' }],
          });

          expect(res.status).toBe(201);
          expect(res.body.data).toMatchObject({ contentTypes: [productUID] });
          workflow2 = res.body.data;
        });

        test('All product entities should have the new first stage', async () => {
          const products = await findAll(productUID);

          expect(products.results).toHaveLength(2);
          for (const product of products.results) {
            expect(product[ENTITY_STAGE_ATTRIBUTE].id).toBe(workflow2.stages[0].id);
          }
        });

        test('Original workflow should be updated', async () => {
          const workflow = await getWorkflow(workflow1.id);
          expect(workflow).toMatchObject({ contentTypes: [] });
        });
      });

      test("It shouldn't create a workflow with invalid content type", async () => {
        const res = await createWorkflow({ contentTypes: ['someUID'] });
        expect(res.status).toBe(400);
      });

      test('It should create a workflow with a required stage to publish', async () => {
        const res = await createWorkflow({
          contentTypes: [dogUID],
          stages: [{ name: 'Review' }, { name: 'Done' }],
          stageRequiredToPublishName: 'Done',
        });

        expect(res.status).toBe(201);
        expect(res.body.data).toMatchObject({ contentTypes: [dogUID] });

        const dogs = await findAll(dogUID);
        expect(dogs.results).toHaveLength(2);

        const dog = dogs.results[0];

        // If we try to publish, should fail because is not at the required stage
        const publishRes = await rq.post(
          `/content-manager/collection-types/${dogUID}/${dog.documentId}/actions/publish`
        );
        expect(publishRes.status).toBe(400);

        const reviewRes = await rq.put(
          `/review-workflows/content-manager/collection-types/${dogUID}/${dog.documentId}/stage`,
          { body: { data: { id: res.body.data.stages[1].id } } }
        );
        expect(reviewRes.status).toBe(200);

        // Publish
        const publishRes2 = await rq.post(
          `/content-manager/collection-types/${dogUID}/${dog.documentId}/actions/publish`
        );
        expect(publishRes2.status).toBe(200);
      });
    });

    describe('Update workflow', () => {
      let workflow1: any;
      let workflow2: any;

      describe('Basic update', () => {
        test('It should assign a content type', async () => {
          workflow1 = await createWorkflow({ contentTypes: [] }).then((res) => res.body.data);

          const res = await updateWorkflow(workflow1.id, {
            contentTypes: [productUID],
          });

          expect(res.status).toBe(200);
          expect(res.body.data).toMatchObject({ contentTypes: [productUID] });
        });

        test('All product entities should have the first stage', async () => {
          const products = await findAll(productUID);

          expect(products.results).toHaveLength(2);
          for (const product of products.results) {
            expect(product[ENTITY_STAGE_ATTRIBUTE].id).toBe(workflow1.stages[0].id);
          }
        });
      });

      // Depends on the previous test
      describe('Steal content type', () => {
        test('It should be able to steal a content type from another workflow', async () => {
          workflow2 = await createWorkflow({ contentTypes: [] }).then((res) => res.body.data);
          const res = await updateWorkflow(workflow2.id, { contentTypes: [productUID] });
          expect(res.status).toBe(200);
          expect(res.body.data).toMatchObject({ contentTypes: [productUID] });
        });

        test('All product entities should have the new first stage', async () => {
          const products = await findAll(productUID);

          expect(products.results).toHaveLength(2);
          for (const product of products.results) {
            expect(product[ENTITY_STAGE_ATTRIBUTE].id).toBe(workflow2.stages[0].id);
          }
        });

        test('Original workflow should be updated', async () => {
          const workflow = await getWorkflow(workflow1.id);
          expect(workflow).toMatchObject({ contentTypes: [] });
        });
      });

      // Depends on the previous test
      describe('Unassign content type', () => {
        test('It should unassign content type', async () => {
          const res = await updateWorkflow(workflow2.id, { contentTypes: [] });
          expect(res.status).toBe(200);
          expect(res.body.data).toMatchObject({ contentTypes: [] });
        });

        test('All product entities should have null stage', async () => {
          const products = await findAll(productUID);

          expect(products.results).toHaveLength(2);
          for (const product of products.results) {
            expect(product[ENTITY_STAGE_ATTRIBUTE]).toBeNull();
          }
        });
      });

      // Depends on the previous test
      describe('Assign multiple content types', () => {
        test('It should assign multiple content types', async () => {
          const res = await updateWorkflow(workflow1.id, {
            contentTypes: [productUID, articleUID],
          });

          expect(res.status).toBe(200);
          expect(res.body.data).toMatchObject({ contentTypes: [productUID, articleUID] });
        });

        test('It should steal content types from other workflows', async () => {
          // There could be concurrency issues, so assert all workflows are transferred
          const res = await updateWorkflow(workflow2.id, {
            contentTypes: [productUID, articleUID],
          });

          const updatedWorkflow1 = await getWorkflow(workflow1.id);

          expect(res.status).toBe(200);
          expect(res.body.data).toMatchObject({ contentTypes: [productUID, articleUID] });

          expect(updatedWorkflow1).toMatchObject({ contentTypes: [] });
        });
      });

      describe('Assign and update stages', () => {
        test('It should assign and update stages', async () => {
          workflow1 = await createWorkflow({ contentTypes: [] }).then((res) => res.body.data);

          // Update stages
          const res = await updateWorkflow(workflow1.id, {
            contentTypes: [productUID],
            stages: [{ id: workflow1.stages[0].id, name: 'Review' }],
          });

          expect(res.status).toBe(200);
          expect(res.body.data).toMatchObject({
            contentTypes: [productUID],
            stages: [{ name: 'Review' }],
          });
        });

        test('All product entities should have the new first stage', async () => {
          const products = await findAll(productUID);

          expect(products.results).toHaveLength(2);
          for (const product of products.results) {
            expect(product[ENTITY_STAGE_ATTRIBUTE].id).toBe(workflow1.stages[0].id);
            expect(product[ENTITY_STAGE_ATTRIBUTE].name).toBe('Review');
          }
        });
      });
    });

    describe('Delete workflow', () => {
      let workflow: any;
      test('It should delete the workflow', async () => {
        workflow = await createWorkflow({ contentTypes: [productUID] }).then(
          (res) => res.body.data
        );

        const res = await deleteWorkflow(workflow.id);
        expect(res.status).toBe(200);
      });

      // Depends on the previous test
      test('All entities should have null stage', async () => {
        const products = await findAll(productUID);

        expect(products.results).toHaveLength(2);
        for (const product of products.results) {
          expect(product[ENTITY_STAGE_ATTRIBUTE]).toBeNull();
        }
      });
    });

    describe('Orphaned content type', () => {
      // A stored UID can outlive its model, e.g. a workflow imported from another project
      const orphanUID = 'api::missing.missing';

      const createWorkflowWithOrphan = async () => {
        const workflow = await createWorkflow({ contentTypes: [] }).then((res) => res.body.data);

        // Write the UID directly, as the API rejects unknown content types
        await queryDb(ctx.server, WORKFLOW_MODEL_UID, 'update', {
          where: { id: workflow.id },
          data: { contentTypes: [orphanUID] },
        });

        return workflow;
      };

      test('It should unassign an orphaned content type', async () => {
        const workflow = await createWorkflowWithOrphan();

        const res = await updateWorkflow(workflow.id, { contentTypes: [] });

        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ contentTypes: [] });
      });

      test('It should delete a workflow with an orphaned content type', async () => {
        const workflow = await createWorkflowWithOrphan();

        const res = await deleteWorkflow(workflow.id);

        expect(res.status).toBe(200);
        expect(await getWorkflow(workflow.id)).toBeUndefined();
      });

      test('It should delete a stage of a workflow with an orphaned content type', async () => {
        const workflow = await createWorkflowWithOrphan();
        const [firstStage] = workflow.stages;

        const res = await updateWorkflow(workflow.id, {
          stages: [{ id: firstStage.id, name: firstStage.name }],
        });

        expect(res.status).toBe(200);
        expect(res.body.data.stages).toMatchObject([{ id: firstStage.id }]);
      });
    });

    describe('Creating entity assigned to a workflow', () => {
      let workflow: any;
      test('When content type is assigned to workflow, new entries should be added to the first stage of the default workflow', async () => {
        // Create a workflow with product content type
        workflow = await createWorkflow({ contentTypes: [productUID] }).then(
          (res) => res.body.data
        );

        const entry = await createEntry(productUID, { name: 'Product' });
        expect(entry[ENTITY_STAGE_ATTRIBUTE].id).toEqual(workflow.stages[0].id);
      });

      // Depends on the previous test
      test('When content type is not assigned to workflow, new entries should have a null stage', async () => {
        // Unassign product content type from default workflow
        await updateWorkflow(workflow.id, { contentTypes: [] });

        const entry = await createEntry(productUID, { name: 'Product' });
        expect(entry[ENTITY_STAGE_ATTRIBUTE]).toBeNull();
      });
    });

    describe('Content manager configuration', () => {
      const getConfigurationOptions = async (uid: UID.ContentType) => {
        const { body } = await rq.get(`/content-manager/content-types/${uid}/configuration`);
        return body.data.contentType.options;
      };

      test('Assigning and unassigning a content type keeps its other configuration options', async () => {
        const res = await rq.put(`/content-manager/content-types/${dogUID}/configuration`, {
          body: { options: { custom: 'value' } },
        });
        expect(res.status).toBe(200);

        const workflow = await createWorkflow({ contentTypes: [dogUID] }).then(
          (created) => created.body.data
        );
        expect(await getConfigurationOptions(dogUID)).toMatchObject({
          custom: 'value',
          reviewWorkflows: true,
        });

        await updateWorkflow(workflow.id, { contentTypes: [] });
        expect(await getConfigurationOptions(dogUID)).toMatchObject({
          custom: 'value',
          reviewWorkflows: false,
        });
      });
    });
  }
);
