import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldComponent, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

const componentUid = 'default.layoutpermissions';
const component = {
  displayName: 'layoutpermissions',
  attributes: {
    title: { type: 'string' },
  },
};

const configurationUrl = `/content-manager/components/${componentUid}/configuration`;

interface ComponentConfiguration {
  uid: string;
  settings: { pageSize: number } & Record<string, unknown>;
  metadatas: Record<string, unknown>;
  layouts: Record<string, unknown>;
}

const roleWithPermissions = (code: string, actions: string[]) => ({
  name: code,
  code,
  description: code,
  permissions: actions.map((action) => ({ action })),
});

const userWithRole = (code: string) => ({
  firstname: code,
  lastname: 'User',
  email: `${code}@strapi.io`,
  password: 'Layout123',
  roles: [code],
});

// Configuring a content type's view doesn't cover components
const deniedRole = roleWithPermissions('component-layout-denied', [
  'plugin::content-manager.collection-types.configure-view',
]);
const allowedRole = roleWithPermissions('component-layout-allowed', [
  'plugin::content-manager.components.configure-layout',
]);
const deniedUser = userWithRole(deniedRole.code);
const allowedUser = userWithRole(allowedRole.code);

/**
 * Reading or changing a component's view configuration needs the
 * `plugin::content-manager.components.configure-layout` permission, as the admin
 * UI's component configuration page does.
 */
describe('Content Manager - component configuration permissions', () => {
  let ctx: TestApp;
  let adminRq: Rq;
  let withoutPermissionRq: Rq;
  let withPermissionRq: Rq;

  const findStoredConfiguration = async (): Promise<ComponentConfiguration> => {
    const res = await adminRq({ method: 'GET', url: configurationUrl });
    expect(res.statusCode).toBe(200);
    return res.body.data.component;
  };

  // The body the admin UI sends, with another page size
  const updateBody = (
    { settings, metadatas, layouts }: ComponentConfiguration,
    pageSize: number
  ) => ({
    settings: { ...settings, pageSize },
    metadatas,
    layouts,
  });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-components-configuration-permissions',
      scaffold(app) {
        scaffoldComponent(app, { uid: componentUid, ...component });
      },
      seed: {
        adminRoles: [deniedRole, allowedRole],
        adminUsers: [SUPER_ADMIN, deniedUser, allowedUser],
      },
    });

    adminRq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    withoutPermissionRq = asRq(await createAdminClient(ctx.server, deniedUser));
    withPermissionRq = asRq(await createAdminClient(ctx.server, allowedUser));
  });

  afterAll(stopAllServers);

  describe('without components.configure-layout', () => {
    test('cannot read the configuration', async () => {
      const res = await withoutPermissionRq({ method: 'GET', url: configurationUrl });

      expect(res.statusCode).toBe(403);
    });

    test('cannot change the configuration', async () => {
      const stored = await findStoredConfiguration();
      const pageSize = stored.settings.pageSize === 50 ? 20 : 50;

      const res = await withoutPermissionRq({
        method: 'PUT',
        url: configurationUrl,
        body: updateBody(stored, pageSize),
      });

      expect(res.statusCode).toBe(403);
      expect((await findStoredConfiguration()).settings.pageSize).toBe(stored.settings.pageSize);
    });
  });

  describe('with components.configure-layout', () => {
    test('can read the configuration', async () => {
      const res = await withPermissionRq({ method: 'GET', url: configurationUrl });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.component.uid).toBe(componentUid);
    });

    test('can change the configuration', async () => {
      const stored = await findStoredConfiguration();
      const pageSize = stored.settings.pageSize === 50 ? 20 : 50;

      const res = await withPermissionRq({
        method: 'PUT',
        url: configurationUrl,
        body: updateBody(stored, pageSize),
      });

      expect(res.statusCode).toBe(200);
      expect((await findStoredConfiguration()).settings.pageSize).toBe(pageSize);
    });
  });
});
