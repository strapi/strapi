import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import {
  ERRORS,
  STAGE_MODEL_UID,
  WORKFLOW_MODEL_UID,
  ENTITY_STAGE_ATTRIBUTE,
  ENTITY_ASSIGNEE_ATTRIBUTE,
} from './constants';
import {
  createAdminClient,
  createClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../helpers';

const productUID: UID.ContentType = 'api::product.product';
const productPluralName = 'products';

const restrictedUserInfo = {
  email: 'restricted@user.io',
  password: 'Restricted123',
  firstname: 'Restricted',
  lastname: 'User',
  roles: ['restricted-role'],
};

type Row = Record<string, any>;

const withoutUpdatedAt = ({ updatedAt: _updatedAt, ...rest }: Row) => rest;

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'rw-review-workflows',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'product',
        draftAndPublish: true,
        attributes: { name: { type: 'string' } },
      });
      scaffoldServerScript(app, path.join(__dirname, 'server/slow-stage-moves.js'));
    },
    seed: {
      adminRoles: [{ name: 'restricted-role', code: 'restricted-role' }],
      adminUsers: [SUPER_ADMIN, restrictedUserInfo],
      // Authenticates the content API, and shows that admin routes refuse an API token
      apiTokens: [{ name: 'RW - Full Access', type: 'full-access' }],
    },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'review-workflows',
  () => ctx?.server,
  'Review workflows',
  () => {
    const requests = {} as {
      public: Client;
      admin: Awaited<ReturnType<typeof createAdminClient>>;
    };
    let defaultStage: Row;
    let secondStage: Row;
    let testWorkflow: Row;
    let createdWorkflow: Row;

    const createEntry = async (uid: UID.ContentType, data: Record<string, unknown>) => {
      const { body } = await requests.admin.post(`/content-manager/collection-types/${uid}`, {
        body: data,
      });

      return body.data;
    };

    const findAll = async (uid: UID.ContentType) => {
      const { body } = await requests.admin.get(`/content-manager/collection-types/${uid}`);
      return body;
    };

    const publishEntry = async (uid: UID.ContentType, id: string) => {
      return requests.admin.post(`/content-manager/collection-types/${uid}/${id}/actions/publish`);
    };

    const updateStage = async (
      uid: UID.ContentType,
      id: string,
      stage: Row,
      locale: string | undefined = undefined
    ) => {
      const { body, status } = await requests.admin.put(
        `/review-workflows/content-manager/collection-types/${uid}/${id}/stage`,
        {
          body: { data: { id: stage.id } },
          query: { locale },
        }
      );
      return { data: body.data, status, error: body.error };
    };

    beforeAll(async () => {
      requests.admin = await createAdminClient(ctx.server, SUPER_ADMIN);
      requests.public = createClient(ctx.server, {
        token: ctx.seeded.apiTokens.find((token) => token.name === 'RW - Full Access')!.accessKey,
      });

      defaultStage = await queryDb<Row>(ctx.server, STAGE_MODEL_UID, 'create', {
        data: { name: 'Stage' },
      });
      secondStage = await queryDb<Row>(ctx.server, STAGE_MODEL_UID, 'create', {
        data: { name: 'Stage 2' },
      });
      testWorkflow = await queryDb<Row>(ctx.server, WORKFLOW_MODEL_UID, 'create', {
        data: {
          contentTypes: [],
          name: 'workflow',
          stages: [defaultStage.id, secondStage.id],
        },
      });
    });

    beforeEach(async () => {
      testWorkflow = await queryDb<Row>(ctx.server, WORKFLOW_MODEL_UID, 'update', {
        where: { id: testWorkflow.id },
        data: {
          uid: 'workflow',
          stages: { set: [defaultStage.id, secondStage.id] },
          stageRequiredToPublish: { set: [secondStage.id] },
        },
      });
      defaultStage = await queryDb<Row>(ctx.server, STAGE_MODEL_UID, 'update', {
        where: { id: defaultStage.id },
        data: { name: 'Stage' },
      });
      secondStage = await queryDb<Row>(ctx.server, STAGE_MODEL_UID, 'update', {
        where: { id: secondStage.id },
        data: { name: 'Stage 2' },
      });
    });

    describe('Workflow setup', () => {
      describe('Get workflows', () => {
        test("It shouldn't be available for public", async () => {
          const res = await requests.public.get('/review-workflows/workflows');

          expect(res.status).toBe(401);
        });

        test('It should be available for every connected users (admin)', async () => {
          const res = await requests.admin.get('/review-workflows/workflows');

          expect(res.status).toBe(200);
          expect(Array.isArray(res.body.data)).toBeTruthy();
          // Why 2 workflows ? One added by the test, the other one should be the default workflow added in bootstrap
          expect(res.body.data).toHaveLength(2);
        });
      });

      describe('Create workflow', () => {
        test('It should create a workflow without stages', async () => {
          const res = await requests.admin.post('/review-workflows/workflows', {
            body: {
              data: {
                name: 'testWorkflow',
                stages: [],
              },
            },
          });

          expect(res.status).toBe(400);
          expect(res.body.error.message).toBe('Can not create a workflow without stages');
        });
        test('It should create a workflow with stages and required stage for publish', async () => {
          const res = await requests.admin.post('/review-workflows/workflows?populate=stages', {
            body: {
              data: {
                name: 'createdWorkflow',
                stages: [
                  { name: 'Stage 1', color: '#343434' },
                  { name: 'Stage 2', color: '#141414' },
                ],
                stageRequiredToPublishName: 'Stage 2',
              },
            },
          });

          expect(res.status).toBe(201);
          expect(res.body.data).toMatchObject({
            name: 'createdWorkflow',
            stages: [
              { name: 'Stage 1', color: '#343434' },
              { name: 'Stage 2', color: '#141414' },
            ],
            stageRequiredToPublish: { name: 'Stage 2' },
          });

          createdWorkflow = res.body.data;
        });
        test('It should not create a workflow with a name that already exists', async () => {
          const res = await requests.admin.post('/review-workflows/workflows', {
            body: {
              data: {
                name: testWorkflow.name,
                stages: [{ name: 'Stage 1' }],
              },
            },
          });

          expect(res.status).toBe(400);
          expect(res.body.error).toMatchObject({
            name: 'ValidationError',
            message: 'A workflow with this name already exists.',
            details: { errors: [{ path: ['name'] }] },
          });
        });
      });

      describe('Update workflow', () => {
        test('It should update a workflow', async () => {
          const res = await requests.admin.put(
            `/review-workflows/workflows/${createdWorkflow.id}`,
            { body: { data: { name: 'updatedWorkflow' } } }
          );

          expect(res.status).toBe(200);
          expect(res.body.data).toMatchObject({ name: 'updatedWorkflow' });
        });

        test('It should update a workflow with stages', async () => {
          const res = await requests.admin.put(
            `/review-workflows/workflows/${createdWorkflow.id}?populate=stages`,
            {
              body: {
                data: {
                  name: 'updatedWorkflow',
                  stages: [
                    { id: createdWorkflow.stages[0].id, name: 'Stage 1_Updated' },
                    { name: 'Stage 2' },
                  ],
                },
              },
            }
          );

          expect(res.status).toBe(200);
          expect(res.body.data).toMatchObject({
            name: 'updatedWorkflow',
            stages: [
              { id: createdWorkflow.stages[0].id, name: 'Stage 1_Updated' },
              { name: 'Stage 2' },
            ],
          });
        });

        test('It should not rename a workflow to a name that already exists', async () => {
          const res = await requests.admin.put(
            `/review-workflows/workflows/${createdWorkflow.id}`,
            { body: { data: { name: testWorkflow.name } } }
          );

          expect(res.status).toBe(400);
          expect(res.body.error).toMatchObject({
            name: 'ValidationError',
            message: 'A workflow with this name already exists.',
            details: { errors: [{ path: ['name'] }] },
          });
        });
      });

      describe('Delete workflow', () => {
        test('It should delete a workflow', async () => {
          const createdRes = await requests.admin.post('/review-workflows/workflows', {
            body: { data: { name: 'testWorkflow', stages: [{ name: 'Stage 1' }] } },
          });

          const res = await requests.admin.delete(
            `/review-workflows/workflows/${createdRes.body.data.id}`
          );

          expect(res.status).toBe(200);
          expect(res.body.data).toMatchObject({ name: 'testWorkflow' });
        });
        test("It shouldn't delete a workflow that does not exist", async () => {
          const res = await requests.admin.delete(`/review-workflows/workflows/123456789`);

          expect(res.status).toBe(404);
          expect(res.body.data).toBeNull();
        });
      });
    });

    describe('Stage setup', () => {
      describe('Get stages', () => {
        test("It shouldn't be available for public", async () => {
          const res = await requests.public.get(
            `/review-workflows/workflows/${testWorkflow.id}/stages`
          );

          expect(res.status).toBe(401);
        });
        test('It should be available for every connected users (admin)', async () => {
          const res = await requests.admin.get(
            `/review-workflows/workflows/${testWorkflow.id}/stages`
          );

          expect(res.status).toBe(200);
          expect(Array.isArray(res.body.data)).toBeTruthy();
          expect(res.body.data).toHaveLength(2);
        });
      });

      describe('Get stage by id', () => {
        test("It shouldn't be available for public", async () => {
          const res = await requests.public.get(
            `/review-workflows/workflows/${testWorkflow.id}/stages/${secondStage.id}`
          );

          expect(res.status).toBe(401);
        });
        test('It should be available for every connected users (admin)', async () => {
          const res = await requests.admin.get(
            `/review-workflows/workflows/${testWorkflow.id}/stages/${secondStage.id}`
          );

          expect(res.status).toBe(200);
          expect(res.body.data).toBeInstanceOf(Object);
          expect(res.body.data).toEqual(secondStage);
        });
        test("It shouldn't return a stage that does not exist", async () => {
          const res = await requests.admin.get(
            `/review-workflows/workflows/${testWorkflow.id}/stages/123456789`
          );

          expect(res.status).toBe(404);
        });
        test("It shouldn't return a stage that belongs to another workflow", async () => {
          const otherStage = await queryDb<Row>(ctx.server, STAGE_MODEL_UID, 'create', {
            data: { name: 'Other stage' },
          });
          const otherWorkflow = await queryDb<Row>(ctx.server, WORKFLOW_MODEL_UID, 'create', {
            data: { contentTypes: [], name: 'other workflow', stages: [otherStage.id] },
          });

          const res = await requests.admin.get(
            `/review-workflows/workflows/${testWorkflow.id}/stages/${otherStage.id}`
          );

          await queryDb(ctx.server, WORKFLOW_MODEL_UID, 'delete', {
            where: { id: otherWorkflow.id },
          });
          await queryDb(ctx.server, STAGE_MODEL_UID, 'delete', { where: { id: otherStage.id } });

          expect(res.status).toBe(404);
        });
      });

      describe('Populate', () => {
        const getStageRoutes = () => [
          {
            name: 'find',
            url: `/review-workflows/workflows/${testWorkflow.id}/stages`,
            getStage: (body: any) => body.data.find((stage: Row) => stage.id === secondStage.id),
          },
          {
            name: 'findById',
            url: `/review-workflows/workflows/${testWorkflow.id}/stages/${secondStage.id}`,
            getStage: (body: any) => body.data,
          },
        ];

        // Each query string populate shape must populate the stage workflow
        test.each([
          ['populate=*'],
          ['populate=workflow'],
          ['populate=workflow,permissions'],
          ['populate[0]=workflow'],
          ['populate[workflow]=true'],
        ])('It should populate the workflow with %s', async (query) => {
          for (const route of getStageRoutes()) {
            const res = await requests.admin.get(`${route.url}?${query}`);

            expect({ route: route.name, status: res.status }).toEqual({
              route: route.name,
              status: 200,
            });
            expect(route.getStage(res.body).workflow).toMatchObject({ id: testWorkflow.id });
          }
        });

        test('It should not populate the workflow without populate', async () => {
          for (const route of getStageRoutes()) {
            const res = await requests.admin.get(route.url);

            expect(res.status).toBe(200);
            expect(route.getStage(res.body).workflow).toBeUndefined();
          }
        });

        test('It should reject a populate it cannot convert with a 400', async () => {
          for (const route of getStageRoutes()) {
            const res = await requests.admin.get(`${route.url}?populate[0][workflow]=true`);

            expect({ route: route.name, status: res.status }).toEqual({
              route: route.name,
              status: 400,
            });
            expect(res.body.error.name).toBe('ValidationError');
          }
        });
      });
    });

    describe('Assignee updates in Content Manager', () => {
      describe('Can update assignee on an entity if review workflow is enabled', () => {
        beforeAll(async () => {
          // Assign Product to workflow so workflow is active on this CT
          await requests.admin.put(`/review-workflows/workflows/${testWorkflow.id}?populate=*`, {
            body: { data: { contentTypes: [productUID] } },
          });
        });

        test('Should update the assignee on an entity', async () => {
          const entry = await createEntry(productUID, { name: 'Product' });
          const { user } = requests.admin;

          const response = await requests.admin.put(
            `/review-workflows/content-manager/collection-types/${productUID}/${entry.documentId}/assignee`,
            // TODO: Test with other locales
            { body: { data: { id: user.id } }, query: { locale: undefined } }
          );

          expect(response.status).toBe(200);
          const assignee = response.body.data[ENTITY_ASSIGNEE_ATTRIBUTE];
          expect(assignee.id).toEqual(user.id);
          expect(assignee).not.toHaveProperty('password');
        });

        test('Correctly sanitize private fields of assignees in the content API', async () => {
          const assigneeAttribute = 'strapi_assignee';

          const { status, body } = await requests.public.get(`/api/${productPluralName}`, {
            query: { populate: assigneeAttribute, status: 'draft' },
          });

          // Assigne user to entry
          const entry = await createEntry(productUID, { name: 'Product' });
          const { user } = requests.admin;
          await requests.admin.put(
            `/review-workflows/content-manager/collection-types/${productUID}/${entry.documentId}/assignee`,
            { body: { data: { id: user.id } } }
          );

          expect(status).toBe(200);
          expect(body.data.length).toBeGreaterThan(0);

          const privateUserFields = [
            'password',
            'email',
            'resetPasswordToken',
            'registrationToken',
            'isActive',
            'roles',
            'blocked',
          ];

          // Assert that every assignee returned is sanitized correctly
          body.data.forEach((item: Row) => {
            expect(item).toHaveProperty(assigneeAttribute);

            if (item[assigneeAttribute]) {
              privateUserFields.forEach((field) => {
                expect(item[assigneeAttribute]).not.toHaveProperty(field);
              });
            }
          });
        });

        test('Should throw an error if user does not exist', async () => {
          const entry = await createEntry(productUID, { name: 'Product' });

          const response = await requests.admin.put(
            `/review-workflows/content-manager/collection-types/${productUID}/${entry.documentId}/assignee`,
            { body: { data: { id: 1234 } } }
          );

          expect(response.status).toBe(400);
          expect(response.body.error).toBeDefined();
          expect(response.body.error.name).toEqual('ApplicationError');
          expect(response.body.error.message).toEqual('Selected user does not exist');
        });
      });

      describe("Document Status should not change to 'Modified' when modifying the assignee", () => {
        test('When updating the assignee', async () => {
          const entry = await createEntry(productUID, { name: 'Product' });

          // Update stage to make entry publishable
          await updateStage(productUID, entry.documentId, secondStage);
          await publishEntry(productUID, entry.documentId);

          // Update the assignee of the entry
          await requests.admin.put(
            `/review-workflows/content-manager/collection-types/${productUID}/${entry.documentId}/assignee`,
            { body: { data: { id: requests.admin.user.id } } }
          );

          // Find entity and check its status
          const updatedEntry = await requests.admin.get(
            `/content-manager/collection-types/${productUID}/${entry.documentId}`
          );

          expect(updatedEntry.body.data.status).toBe('published');
        });

        test('When removing the assignee', async () => {
          const entry = await createEntry(productUID, { name: 'Product' });

          // Update stage to make entry publishable
          await updateStage(productUID, entry.documentId, secondStage);
          await publishEntry(productUID, entry.documentId);

          // Assign the entry, then remove the assignee
          const assignResponse = await requests.admin.put(
            `/review-workflows/content-manager/collection-types/${productUID}/${entry.documentId}/assignee`,
            { body: { data: { id: requests.admin.user.id } } }
          );
          expect(assignResponse.status).toBe(200);

          const removeResponse = await requests.admin.put(
            `/review-workflows/content-manager/collection-types/${productUID}/${entry.documentId}/assignee`,
            { body: { data: { id: null } } }
          );
          expect(removeResponse.status).toBe(200);
          expect(removeResponse.body.data[ENTITY_ASSIGNEE_ATTRIBUTE]).toBeNull();

          // Find entity and check its status
          const updatedEntry = await requests.admin.get(
            `/content-manager/collection-types/${productUID}/${entry.documentId}`
          );

          expect(updatedEntry.body.data.status).toBe('published');
        });
      });

      describe('Cannot update assignee on an entity if review workflow is disabled', () => {
        beforeAll(async () => {
          // Unassign Product to workflow so workflow is inactive on this CT
          await requests.admin.put(`/review-workflows/workflows/${testWorkflow.id}?populate=*`, {
            body: { data: { contentTypes: [] } },
          });
        });

        test('Should not update the entity', async () => {
          await requests.admin.put(`/review-workflows/workflows/${testWorkflow.id}?populate=*`, {
            body: { data: { contentTypes: [] } },
          });

          const entry = await createEntry(productUID, { name: 'Product' });

          const response = await requests.admin.put(
            `/review-workflows/content-manager/collection-types/${productUID}/${entry.documentId}/assignee`,
            { body: { data: { id: requests.admin.user.id } } }
          );

          expect(response.status).toBe(400);
          expect(response.body.error).toBeDefined();
          expect(response.body.error.name).toBe('ApplicationError');
        });
      });
    });

    describe('Stage updates in Content Manager', () => {
      describe('Publishing entries with required stage for publish', () => {
        beforeAll(async () => {
          await requests.admin.put(`/review-workflows/workflows/${testWorkflow.id}?populate=*`, {
            body: { data: { contentTypes: [productUID] } },
          });
        });

        afterAll(async () => {
          await requests.admin.put(`/review-workflows/workflows/${testWorkflow.id}?populate=*`, {
            body: { data: { contentTypes: [] } },
          });
        });

        test('It should publish an entry if the required stage for publish is set', async () => {
          const entry = await createEntry(productUID, { name: 'Product' });

          const res = await requests.admin.put(
            `/review-workflows/content-manager/collection-types/${productUID}/${entry.documentId}/stage`,
            { body: { data: { id: secondStage.id } } }
          );

          expect(res.status).toBe(200);

          const publishRes = await publishEntry(productUID, entry.documentId);
          expect(publishRes.status).toBe(200);
        });

        test('It should not publish an entry if the required stage for publish is not set', async () => {
          const entry = await createEntry(productUID, { name: 'Product' });

          const publishRes = await publishEntry(productUID, entry.documentId);

          expect(publishRes.status).toBe(400);
        });
      });

      describe('Replace stages of a workflow', () => {
        let stagesUpdateData: Row[];

        beforeEach(() => {
          stagesUpdateData = [
            defaultStage,
            { id: secondStage.id, name: 'new_name' },
            { name: 'new stage' },
          ];
        });

        test("It should assign a default color to stages if they don't have one", async () => {
          const workflowRes = await requests.admin.put(
            `/review-workflows/workflows/${testWorkflow.id}?populate=*`,
            {
              body: {
                data: {
                  stages: [
                    defaultStage,
                    { id: secondStage.id, name: secondStage.name, color: '#000000' },
                  ],
                },
              },
            }
          );

          expect(workflowRes.status).toBe(200);
          expect(workflowRes.body.data.stages[0].color).toBe('#4945FF');
          expect(workflowRes.body.data.stages[1].color).toBe('#000000');
        });
        test("It shouldn't be available for public", async () => {
          const workflowsRes = await requests.public.get(`/review-workflows/workflows?populate=*`);

          expect(workflowsRes.status).toBe(401);
        });
        test('It should be available for every connected users (admin)', async () => {
          const workflowRes = await requests.admin.put(
            `/review-workflows/workflows/${testWorkflow.id}?populate=*`,
            { body: { data: { stages: stagesUpdateData } } }
          );

          expect(workflowRes.status).toBe(200);
          expect(workflowRes.body.data).toBeInstanceOf(Object);
          expect(workflowRes.body.data.stages).toBeInstanceOf(Array);
          expect(workflowRes.body.data.stages[0]).toMatchObject(
            withoutUpdatedAt(stagesUpdateData[0])
          );
          expect(workflowRes.body.data.stages[1]).toMatchObject(
            withoutUpdatedAt(stagesUpdateData[1])
          );
          expect(workflowRes.body.data.stages[2]).toMatchObject({
            id: expect.any(Number),
            ...withoutUpdatedAt(stagesUpdateData[2]),
          });
        });
        test('It should throw an error if trying to delete all stages in a workflow', async () => {
          const workflowRes = await requests.admin.put(
            `/review-workflows/workflows/${testWorkflow.id}?populate=*`,
            { body: { data: { stages: [] } } }
          );

          expect(workflowRes.status).toBe(400);
          expect(workflowRes.body.error).toBeDefined();
          expect(workflowRes.body.error.name).toEqual('ValidationError');
        });
        test('It should throw an error if trying to create stages with duplicated names', async () => {
          const stagesRes = await requests.admin.put(
            `/review-workflows/workflows/${testWorkflow.id}?populate=*`,
            {
              body: {
                data: {
                  stages: [{ name: 'To Do' }, { name: 'To Do' }],
                },
              },
            }
          );

          expect(stagesRes.status).toBe(400);
          expect(stagesRes.body.error).toBeDefined();
          expect(stagesRes.body.error.name).toEqual('ValidationError');
          expect(stagesRes.body.error.message).toBeDefined();
        });
        test('It should throw an error if trying to create more than 200 stages', async () => {
          const stagesRes = await requests.admin.put(
            `/review-workflows/workflows/${testWorkflow.id}?populate=*`,
            {
              // Distinct names, so the request passes the unique-name rule and reaches the stage limit
              body: {
                data: {
                  stages: Array.from({ length: 201 }, (_, index) => ({ name: `stage ${index}` })),
                },
              },
            }
          );

          expect(stagesRes.status).toBe(400);
          expect(stagesRes.body.error).toBeDefined();
          expect(stagesRes.body.error.name).toEqual('ValidationError');
          expect(stagesRes.body.error.message).toBe(ERRORS.STAGES_LIMIT);
        });
      });

      describe('Update a stage on an entity', () => {
        describe('Review Workflow is enabled', () => {
          beforeAll(async () => {
            // Update workflow to assign content type
            await requests.admin.put(`/review-workflows/workflows/${testWorkflow.id}?populate=*`, {
              body: { data: { contentTypes: [productUID] } },
            });
          });

          test('Should update the accordingly on an entity', async () => {
            const entry = await createEntry(productUID, { name: 'Product' });

            const { status, data } = await updateStage(
              productUID,
              entry.documentId,
              secondStage,
              entry.locale
            );

            expect(status).toBe(200);
            expect(data[ENTITY_STAGE_ATTRIBUTE]).toEqual(
              expect.objectContaining({ id: secondStage.id })
            );
          });

          test('Should throw an error if stage does not belong to the workflow', async () => {
            const entry = await createEntry(productUID, { name: 'Product' });

            const { status, error } = await updateStage(
              productUID,
              entry.documentId,
              { id: 1234 },
              entry.locale
            );

            expect(status).toBe(400);
            expect(error).toBeDefined();
            expect(error.name).toEqual('ApplicationError');
            expect(error.message).toEqual('Stage does not belong to workflow "workflow"');
          });

          test('Should return entity stage information to the content API', async () => {
            const stageAttribute = 'strapi_stage';

            const { status, body } = await requests.public.get(`/api/${productPluralName}`, {
              query: { populate: stageAttribute, status: 'draft' },
            });

            expect(status).toBe(200);
            expect(body.data.length).toBeGreaterThan(0);

            body.data.forEach((item: Row) => {
              expect(item).toHaveProperty(stageAttribute);
              expect(item[stageAttribute]).not.toBeNull();
              expect(item[stageAttribute]).toHaveProperty('name');
            });
          });
        });

        describe('Review Workflow is disabled', () => {
          beforeAll(async () => {
            // Update workflow to unassign content type
            await requests.admin.put(`/review-workflows/workflows/${testWorkflow.id}?populate=*`, {
              body: { data: { contentTypes: [] } },
            });
          });
          test('Should not update the entity', async () => {
            const entry = await createEntry(productUID, { name: 'Product' });

            const { status, error } = await updateStage(
              productUID,
              entry.documentId,
              secondStage,
              entry.locale
            );

            expect(status).toBe(400);
            expect(error).toBeDefined();
            expect(error.name).toBe('ApplicationError');
          });
        });
      });

      describe('Listing available stages for transition', () => {
        const endpoint = (id: string) =>
          `/review-workflows/content-manager/collection-types/${productUID}/${id}/stages`;

        let entry: Row;
        let restrictedRequest: Client;

        beforeAll(async () => {
          // Update workflow to assign content type
          await requests.admin.put(`/review-workflows/workflows/${testWorkflow.id}?populate=*`, {
            body: { data: { contentTypes: [productUID] } },
          });

          entry = await createEntry(productUID, { name: 'Product' });

          restrictedRequest = await createAdminClient(ctx.server, restrictedUserInfo);
        });

        test("It shouldn't be available for public", async () => {
          const res = await requests.public.get(endpoint(entry.documentId));

          expect(res.status).toBe(401);
        });

        test('It should return available stages for an admin user', async () => {
          const res = await requests.admin.get(endpoint(entry.documentId));

          expect(res.body.data).toHaveLength(1);
          expect(res.body.data[0]).toMatchObject(secondStage);
        });

        test('It should be forbidden when the user cannot read the content type', async () => {
          const res = await restrictedRequest.get(endpoint(entry.documentId));

          expect(res.status).toBe(403);
        });

        test('It should return an empty list when a user does not have the permission to transition the current stage', async () => {
          const restrictedRole = ctx.seeded.adminRoles.find(
            (role) => role.code === 'restricted-role'
          )!;
          const permissionsRes = await requests.admin.put(
            `/admin/roles/${restrictedRole.id}/permissions`,
            {
              body: {
                permissions: [
                  { action: 'plugin::content-manager.explorer.read', subject: productUID },
                ],
              },
            }
          );
          expect(permissionsRes.status).toBe(200);

          const res = await restrictedRequest.get(endpoint(entry.documentId));

          expect(res.body.data).toHaveLength(0);
        });

        test('It should return workflow metadata with an empty stage list when the entity does not exist for the requested locale', async () => {
          const res = await requests.admin.get(endpoint('non-existent-document-id'));

          expect(res.status).toBe(200);
          expect(res.body.data).toEqual([]);
          expect(res.body.meta).toMatchObject({
            workflowCount: expect.any(Number),
            stageCount: expect.any(Number),
          });
          expect(res.body.meta.stageCount).toBeGreaterThan(0);
        });
      });

      test('Document Status should not change to "Modified" when updating the stage', async () => {
        const entry = await createEntry(productUID, { name: 'Product-stage-status' });

        // Update the stage of the entry so the entry its publishable
        await updateStage(productUID, entry.documentId, secondStage);
        await publishEntry(productUID, entry.documentId);

        // Update the stage of the entry again
        await updateStage(productUID, entry.documentId, defaultStage);

        // Document status should be unchanged (published)
        const updatedEntry = await requests.admin.get(
          `/content-manager/collection-types/${productUID}/${entry.documentId}`
        );

        expect(updatedEntry.body.data.status).toBe('published');
      });

      describe('Deleting a stage when content already exists', () => {
        beforeAll(async () => {
          // Update workflow to assign content type
          await requests.admin.put(`/review-workflows/workflows/${testWorkflow.id}?populate=*`, {
            body: { data: { contentTypes: [productUID] } },
          });
        });

        test('When a stage with content is deleted, the content should keep a stage', async () => {
          const { body } = await requests.admin.put(
            `/review-workflows/workflows/${testWorkflow.id}?populate=*`,
            {
              body: {
                data: { stages: [defaultStage, secondStage, { name: 'Stage to delete' }] },
              },
            }
          );
          const stageToDelete = body.data.stages.find(
            (stage: Row) => stage.name === 'Stage to delete'
          );

          const entries = await Promise.all(
            [1, 2, 3].map((index) =>
              createEntry(productUID, { name: `Product in deleted stage ${index}` })
            )
          );

          await Promise.all(
            entries.map(async (entry) => {
              const { status } = await updateStage(productUID, entry.documentId, stageToDelete);
              expect(status).toBe(200);
            })
          );

          // Simulate a slow database: moving the entities takes some time
          await runInServer(ctx.server, 'slow-stage-moves', 'slowDown');

          // Delete the last stage, its content should be moved to the previous stage
          const { status } = await requests.admin.put(
            `/review-workflows/workflows/${testWorkflow.id}?populate=*`,
            { body: { data: { stages: [defaultStage, secondStage] } } }
          );

          expect(status).toBe(200);
          expect(
            await runInServer<number>(ctx.server, 'slow-stage-moves', 'restore')
          ).toBeGreaterThan(0);

          const entriesAfter = await queryDb<Row[]>(ctx.server, productUID, 'findMany', {
            where: { documentId: { $in: entries.map((entry) => entry.documentId) } },
            populate: [ENTITY_STAGE_ATTRIBUTE],
          });

          expect(entriesAfter).not.toHaveLength(0);
          for (const entry of entriesAfter) {
            expect(entry[ENTITY_STAGE_ATTRIBUTE]?.name).toEqual(secondStage.name);
          }
        });

        test('When content exists in a review stage and this stage is deleted, the content should be moved to the nearest available stage', async () => {
          const products = await findAll(productUID);

          // Move half of the entries to the last stage,
          // and the other half to the first stage
          await Promise.all(
            products.results.map(async (entity: Row) => {
              const { status } = await updateStage(
                productUID,
                entity.documentId,
                entity.id % 2 ? defaultStage : secondStage
              );
              expect(status).toBe(200);
            })
          );
          const stagesBefore = (await findAll(productUID)).results.map(
            (entry: Row) => entry[ENTITY_STAGE_ATTRIBUTE].name
          );
          expect(stagesBefore).toContain(secondStage.name);

          // Delete last stage stage of the default workflow
          const { status } = await requests.admin.put(
            `/review-workflows/workflows/${testWorkflow.id}?populate=*`,
            { body: { data: { stages: [defaultStage] } } }
          );
          expect(status).toBe(200);

          // Expect the content in these stages to be moved to the nearest available stage
          const productsAfter = await findAll(productUID);
          expect(productsAfter.results).toHaveLength(products.results.length);
          for (const entry of productsAfter.results) {
            expect(entry[ENTITY_STAGE_ATTRIBUTE].name).toEqual(defaultStage.name);
          }
        });
      });
    });
  }
);
