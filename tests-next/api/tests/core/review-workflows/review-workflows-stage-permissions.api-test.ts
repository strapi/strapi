import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

const productUID: UID.ContentType = 'api::product.product';

const baseWorkflow = {
  contentTypes: [productUID],
  stages: [{ name: 'Stage 1' }, { name: 'Stage 2' }],
};

const getStageTransitionPermissions = (roleIds: number[]) => {
  return roleIds.map((roleId) => ({
    action: 'admin::review-workflows.stage.transition',
    role: roleId,
  }));
};

// Content Manager read + update on products, for the users of the "to" permission checks
const cmPermissions = [
  { action: 'plugin::content-manager.explorer.read', subject: productUID },
  { action: 'plugin::content-manager.explorer.update', subject: productUID },
];

const allowedUserInfo = {
  email: 'allowed-to-perm@test.io',
  password: 'Testing123!',
  firstname: 'Allowed',
  lastname: 'User',
  roles: ['to-perm-allowed-role'],
};
const deniedUserInfo = {
  email: 'denied-to-perm@test.io',
  password: 'Testing123!',
  firstname: 'Denied',
  lastname: 'User',
  roles: ['to-perm-denied-role'],
};

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'rw-stage-permissions',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'product',
        draftAndPublish: true,
        attributes: { name: { type: 'string' } },
      });
    },
    seed: {
      adminRoles: [
        {
          name: 'to-perm-allowed-role',
          code: 'to-perm-allowed-role',
          description: 'Role allowed to transition to restricted stage',
          permissions: cmPermissions,
        },
        {
          name: 'to-perm-denied-role',
          code: 'to-perm-denied-role',
          description: 'Role denied from transitioning to restricted stage',
          permissions: cmPermissions,
        },
      ],
      adminUsers: [SUPER_ADMIN, allowedUserInfo, deniedUserInfo],
    },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'review-workflows',
  () => ctx?.server,
  'Review workflows',
  () => {
    let rq: Client;
    let roles: Array<{ id: number; name: string; code: string }>;

    const createWorkflow = async (data: Record<string, unknown>) => {
      const name = `workflow-${Math.random().toString(36)}`;
      const req = await rq.post('/review-workflows/workflows?populate=*', {
        body: { data: { name, ...data } },
      });

      return { workflow: req.body.data, status: req.status, error: req.body.error };
    };

    const updateWorkflow = async (id: number, data: Record<string, unknown>) => {
      const req = await rq.put(`/review-workflows/workflows/${id}?populate=stages`, {
        body: { data },
      });

      return { workflow: req.body.data, status: req.status, error: req.body.error };
    };

    const deleteWorkflow = async (id: number) => {
      const req = await rq.delete(`/review-workflows/workflows/${id}`);

      return { workflow: req.body.data, status: req.status, error: req.body.error };
    };

    const findPermissions = (ids: number[]) =>
      queryDb<unknown[]>(ctx.server, 'admin::permission', 'findMany', {
        where: { id: { $in: ids } },
      });

    beforeAll(async () => {
      rq = await createAdminClient(ctx.server, SUPER_ADMIN);

      await createWorkflow(baseWorkflow);

      // The default roles: the roles of the "to" permission checks come after them
      const { body } = await rq.get('/admin/roles');
      roles = body.data.filter((role: { code: string }) => !role.code.startsWith('to-perm-'));
    });

    describe('Assign workflow permissions', () => {
      // Create stage with permissions
      test('Can assign new stage permissions', async () => {
        const { workflow } = await createWorkflow({
          ...baseWorkflow,
          stages: [
            {
              ...baseWorkflow.stages[0],
              fromPermissions: getStageTransitionPermissions([roles[0].id, roles[1].id]),
            },
            baseWorkflow.stages[1],
          ],
        });

        expect(workflow.stages[0].fromPermissions).toHaveLength(2);
      });

      // Can unassign a role
      test('Can remove stage permissions', async () => {
        // Create workflow with permissions to transition to role 0 and 1
        const { workflow } = await createWorkflow({
          ...baseWorkflow,
          stages: [
            {
              ...baseWorkflow.stages[0],
              fromPermissions: getStageTransitionPermissions([roles[0].id, roles[1].id]),
            },
            baseWorkflow.stages[1],
          ],
        });

        // Update workflow to remove role 1
        const { workflow: updatedWorkflow } = await updateWorkflow(workflow.id, {
          stages: [
            {
              ...workflow.stages[0],
              fromPermissions: getStageTransitionPermissions([roles[0].id]),
            },
            workflow.stages[1],
          ],
        });

        // Validate that permissions have been removed from database
        const deletedPermission = await queryDb(ctx.server, 'admin::permission', 'findOne', {
          where: {
            id: workflow.stages[0].fromPermissions[1].id,
          },
        });

        expect(updatedWorkflow.stages[0].fromPermissions).toHaveLength(1);
        expect(deletedPermission).toBeNull();
      });

      test('Deleting stage removes permissions', async () => {
        const { workflow } = await createWorkflow({
          ...baseWorkflow,
          stages: [
            {
              ...baseWorkflow.stages[0],
              fromPermissions: getStageTransitionPermissions([roles[0].id, roles[1].id]),
            },
            baseWorkflow.stages[1],
          ],
        });

        await updateWorkflow(workflow.id, {
          ...workflow,
          stages: [workflow.stages[1]],
        });

        // Deleted stage permissions should be removed from database
        const permissions = await findPermissions(
          workflow.stages[0].fromPermissions.map((p: { id: number }) => p.id)
        );

        expect(permissions).toHaveLength(0);
      });

      test('Deleting workflow removes permissions', async () => {
        const { workflow } = await createWorkflow({
          ...baseWorkflow,
          stages: [
            {
              ...baseWorkflow.stages[0],
              fromPermissions: getStageTransitionPermissions([roles[0].id, roles[1].id]),
            },
          ],
        });

        await deleteWorkflow(workflow.id);

        // Deleted workflow permissions should be removed from database
        const permissions = await findPermissions(
          workflow.stages[0].fromPermissions.map((p: { id: number }) => p.id)
        );

        expect(permissions).toHaveLength(0);
      });

      test('Fails when using invalid action', async () => {
        const { status, error } = await createWorkflow({
          ...baseWorkflow,
          stages: [
            {
              ...baseWorkflow.stages[0],
              fromPermissions: [{ action: 'invalid-action', role: roles[0].id }],
            },
          ],
        });

        expect(status).toBe(400);
        expect(error.name).toBe('ValidationError');
      });

      test('Can send permissions as undefined to apply partial update', async () => {
        // Creates workflow with permissions
        const { workflow } = await createWorkflow({
          ...baseWorkflow,
          stages: [
            {
              ...baseWorkflow.stages[0],
              fromPermissions: getStageTransitionPermissions([roles[0].id]),
            },
          ],
        });

        const { workflow: updatedWorkflow } = await updateWorkflow(workflow.id, {
          ...workflow,
          stages: [
            {
              ...workflow.stages[0],
              fromPermissions: undefined,
            },
          ],
        });

        // Permissions should be kept
        expect(updatedWorkflow.stages[0].fromPermissions).toHaveLength(1);
      });
    });

    describe('Assign "to" stage permissions', () => {
      test('Can assign new "to" permissions on stage creation', async () => {
        const { workflow } = await createWorkflow({
          ...baseWorkflow,
          stages: [
            baseWorkflow.stages[0],
            {
              ...baseWorkflow.stages[1],
              toPermissions: getStageTransitionPermissions([roles[0].id]),
            },
          ],
        });

        expect(workflow.stages[1].toPermissions).toHaveLength(1);
        expect(workflow.stages[1].toPermissions[0].role).toBe(roles[0].id);
      });

      test('Can assign both "from" and "to" permissions on the same stage', async () => {
        const { workflow } = await createWorkflow({
          ...baseWorkflow,
          stages: [
            {
              ...baseWorkflow.stages[0],
              fromPermissions: getStageTransitionPermissions([roles[0].id]),
              toPermissions: getStageTransitionPermissions([roles[1].id]),
            },
            baseWorkflow.stages[1],
          ],
        });

        expect(workflow.stages[0].fromPermissions).toHaveLength(1);
        expect(workflow.stages[0].toPermissions).toHaveLength(1);
        expect(workflow.stages[0].fromPermissions[0].role).toBe(roles[0].id);
        expect(workflow.stages[0].toPermissions[0].role).toBe(roles[1].id);
      });

      test('Can update "to" permissions', async () => {
        const { workflow } = await createWorkflow({
          ...baseWorkflow,
          stages: [
            baseWorkflow.stages[0],
            {
              ...baseWorkflow.stages[1],
              toPermissions: getStageTransitionPermissions([roles[0].id, roles[1].id]),
            },
          ],
        });

        expect(workflow.stages[1].toPermissions).toHaveLength(2);

        const { workflow: updatedWorkflow } = await updateWorkflow(workflow.id, {
          stages: [
            workflow.stages[0],
            {
              ...workflow.stages[1],
              toPermissions: getStageTransitionPermissions([roles[0].id]),
            },
          ],
        });

        expect(updatedWorkflow.stages[1].toPermissions).toHaveLength(1);
      });

      test('Deleting stage removes "to" permissions from database', async () => {
        const { workflow } = await createWorkflow({
          ...baseWorkflow,
          stages: [
            baseWorkflow.stages[0],
            {
              ...baseWorkflow.stages[1],
              toPermissions: getStageTransitionPermissions([roles[0].id]),
            },
          ],
        });

        const toPermissionIds = workflow.stages[1].toPermissions.map((p: { id: number }) => p.id);

        await updateWorkflow(workflow.id, {
          ...workflow,
          stages: [workflow.stages[0]],
        });

        expect(await findPermissions(toPermissionIds)).toHaveLength(0);
      });

      test('Deleting workflow removes "to" permissions from database', async () => {
        const { workflow } = await createWorkflow({
          ...baseWorkflow,
          stages: [
            {
              ...baseWorkflow.stages[0],
              toPermissions: getStageTransitionPermissions([roles[0].id]),
            },
          ],
        });

        const toPermissionIds = workflow.stages[0].toPermissions.map((p: { id: number }) => p.id);

        await deleteWorkflow(workflow.id);

        expect(await findPermissions(toPermissionIds)).toHaveLength(0);
      });

      test('Stages without "to" permissions have empty toPermissions array', async () => {
        const { workflow } = await createWorkflow({
          ...baseWorkflow,
          stages: [baseWorkflow.stages[0], baseWorkflow.stages[1]],
        });

        // No toPermissions set - stages should have empty toPermissions (no auto-population)
        expect(workflow.stages[0].toPermissions).toHaveLength(0);
        expect(workflow.stages[1].toPermissions).toHaveLength(0);
      });
    });

    describe('Enforce "to" stage permissions', () => {
      let allowedRequest: Client;
      let deniedRequest: Client;
      let enforcementWorkflow: any;
      let entry: any;

      const stagesEndpoint = (uid: UID.ContentType, documentId: string) =>
        `/review-workflows/content-manager/collection-types/${uid}/${documentId}/stages`;

      const stageTransitionEndpoint = (uid: UID.ContentType, documentId: string) =>
        `/review-workflows/content-manager/collection-types/${uid}/${documentId}/stage`;

      beforeAll(async () => {
        const roleId = (code: string) =>
          ctx.seeded.adminRoles.find((role) => role.code === code)!.id;
        const allowedRoleId = roleId('to-perm-allowed-role');
        const deniedRoleId = roleId('to-perm-denied-role');

        allowedRequest = await createAdminClient(ctx.server, allowedUserInfo);
        deniedRequest = await createAdminClient(ctx.server, deniedUserInfo);

        // Create workflow with both "from" and "to" permissions to isolate "to" enforcement
        const { workflow } = await createWorkflow({
          ...baseWorkflow,
          stages: [
            {
              name: 'Open',
              fromPermissions: getStageTransitionPermissions([allowedRoleId, deniedRoleId]),
              toPermissions: getStageTransitionPermissions([allowedRoleId, deniedRoleId]),
            },
            {
              name: 'Restricted',
              fromPermissions: getStageTransitionPermissions([allowedRoleId, deniedRoleId]),
              toPermissions: getStageTransitionPermissions([allowedRoleId]),
            },
          ],
        });

        enforcementWorkflow = workflow;

        // Create a product entry (it will be assigned to the first stage by default)
        const { body } = await rq.post(`/content-manager/collection-types/${productUID}`, {
          body: { name: 'Enforcement Test Product' },
        });

        entry = body.data;
      });

      const listedStages = (res: {
        body: { data?: Array<{ name: string; canTransitionTo: boolean }> };
      }) => (res.body.data ?? []).map(({ name, canTransitionTo }) => ({ name, canTransitionTo }));

      test('GET .../stages lists the restricted stage as locked for denied role', async () => {
        const res = await deniedRequest.get(stagesEndpoint(productUID, entry.documentId));

        expect(res.status).toBe(200);
        // The entry is in "Open": the other stage is listed, locked, so the admin can show it disabled
        expect(listedStages(res)).toEqual([{ name: 'Restricted', canTransitionTo: false }]);
        // The permissions name the roles of the stage, which this user cannot read
        expect(res.body.data[0]).not.toHaveProperty('permissions');
      });

      test('GET .../stages lists the restricted stage as open for allowed role', async () => {
        const res = await allowedRequest.get(stagesEndpoint(productUID, entry.documentId));

        expect(res.status).toBe(200);
        expect(listedStages(res)).toEqual([{ name: 'Restricted', canTransitionTo: true }]);
      });

      test('PUT .../stage returns 403 when denied role transitions to restricted stage', async () => {
        const restrictedStage = enforcementWorkflow.stages.find(
          (s: { name: string }) => s.name === 'Restricted'
        );

        const res = await deniedRequest.put(stageTransitionEndpoint(productUID, entry.documentId), {
          body: { data: { id: restrictedStage.id } },
        });

        expect(res.status).toBe(403);
      });

      test('PUT .../stage succeeds when allowed role transitions to restricted stage', async () => {
        const restrictedStage = enforcementWorkflow.stages.find(
          (s: { name: string }) => s.name === 'Restricted'
        );

        const res = await allowedRequest.put(
          stageTransitionEndpoint(productUID, entry.documentId),
          { body: { data: { id: restrictedStage.id } } }
        );

        expect(res.status).toBe(200);
      });
    });
  }
);
