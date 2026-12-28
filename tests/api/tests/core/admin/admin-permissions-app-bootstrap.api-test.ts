import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, scaffoldServerScript, startServer, stopAllServers } from '@strapi/tests-shared';

import { port, setupApp, type TestApp } from '../../helpers';

// Registered by server/admin-permissions-app-bootstrap.js
const registerPhaseActionId = 'api::app-register-phase.read';
const bootstrapPhaseActionId = 'api::app-bootstrap-phase.read';
const removedActionId = 'api::app-removed.read';

const REMOVED_ACTION_ENV = 'TEST_APP_REGISTERS_REMOVED_ACTION';

describe('Admin permissions of actions registered in the app lifecycles', () => {
  let ctx: TestApp;
  let roleId: Data.ID;

  const findPermissionActions = async (id: Data.ID) => {
    const permissions = await queryDb<Array<{ action: string }>>(
      ctx.server,
      'admin::permission',
      'findMany',
      { where: { role: { id } } }
    );

    return permissions.map((permission) => permission.action);
  };

  const getSuperAdminRole = () =>
    queryDb<{ id: Data.ID }>(ctx.server, 'admin::role', 'findOne', {
      where: { code: 'strapi-super-admin' },
    });

  /**
   * Starts Strapi again on the same database, with one action registered in the app `register`
   * and one registered in the app `bootstrap`, the phase the contributor docs recommend.
   */
  const startStrapi = async ({
    withRemovedAction = false,
  }: { withRemovedAction?: boolean } = {}) => {
    await ctx.server.stop();
    ctx.server = await startServer(ctx.app, {
      port,
      database: ctx.database,
      env: { [REMOVED_ACTION_ENV]: String(withRemovedAction) },
    });

    // Each boot gives the super admin role a permission for every registered action
    const superAdminActions = await findPermissionActions((await getSuperAdminRole()).id);
    expect(superAdminActions.includes(removedActionId)).toBe(withRemovedAction);
  };

  const createRemovedActionPermission = () =>
    queryDb(ctx.server, 'admin::permission', 'create', {
      data: {
        action: removedActionId,
        subject: null,
        properties: {},
        conditions: [],
        role: roleId,
      },
    });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-permissions-app-bootstrap',
      scaffold(app) {
        scaffoldServerScript(
          app,
          path.join(__dirname, 'server/admin-permissions-app-bootstrap.js')
        );
      },
      seed: {
        adminRoles: [
          {
            name: 'App bootstrap actions role',
            description: 'Holds permissions of actions registered in the app lifecycles',
            permissions: [
              { action: registerPhaseActionId, subject: null, properties: {}, conditions: [] },
              { action: bootstrapPhaseActionId, subject: null, properties: {}, conditions: [] },
            ],
          },
        ],
      },
    });

    roleId = ctx.seeded.adminRoles[0].id;
  });

  afterAll(stopAllServers);

  test('Role keeps its permissions after a restart', async () => {
    expect(await findPermissionActions(roleId)).toEqual(
      expect.arrayContaining([registerPhaseActionId, bootstrapPhaseActionId])
    );

    await startStrapi();

    expect(await findPermissionActions(roleId)).toEqual(
      expect.arrayContaining([registerPhaseActionId, bootstrapPhaseActionId])
    );
  });

  test('Super admin role gets the permissions of every registered action', async () => {
    const superAdminRole = await getSuperAdminRole();

    expect(await findPermissionActions(superAdminRole.id)).toEqual(
      expect.arrayContaining([registerPhaseActionId, bootstrapPhaseActionId])
    );
  });

  test('Stored permission of an action that is no longer registered is deleted after a restart', async () => {
    await startStrapi({ withRemovedAction: true });

    await createRemovedActionPermission();

    expect(await findPermissionActions(roleId)).toEqual(expect.arrayContaining([removedActionId]));

    await startStrapi();

    const actions = await findPermissionActions(roleId);

    expect(actions).not.toContain(removedActionId);
    expect(actions).toEqual(
      expect.arrayContaining([registerPhaseActionId, bootstrapPhaseActionId])
    );
  });

  test('Stored permissions of an action that is no longer registered are all deleted after one restart, even past the first page', async () => {
    // The boot cleanup reads 200 permissions per page
    const removedPermissionCount = 450;

    await startStrapi({ withRemovedAction: true });

    for (let index = 0; index < removedPermissionCount; index += 1) {
      await createRemovedActionPermission();
    }

    expect(
      await queryDb(ctx.server, 'admin::permission', 'count', {
        where: { action: removedActionId, role: { id: roleId } },
      })
    ).toBe(removedPermissionCount);

    await startStrapi();

    expect(
      await queryDb(ctx.server, 'admin::permission', 'count', {
        where: { action: removedActionId },
      })
    ).toBe(0);
    expect(await findPermissionActions(roleId)).toEqual(
      expect.arrayContaining([registerPhaseActionId, bootstrapPhaseActionId])
    );
  });
});
