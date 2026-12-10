import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

const componentUid = 'default.layoutpermissions';
const component = {
  displayName: 'layoutpermissions',
  attributes: {
    title: { type: 'string' },
  },
};

const configurationUrl = `/content-manager/components/${componentUid}/configuration`;

/**
 * Reading or changing a component's view configuration needs the
 * `plugin::content-manager.components.configure-layout` permission, as the admin
 * UI's component configuration page does.
 */
describe('Content Manager - component configuration permissions', () => {
  const builder = createTestBuilder();
  let strapi;
  let utils;
  let adminRq;
  let withoutPermissionRq;
  let withPermissionRq;
  const roles = [];
  const users = [];

  const createRequestForRole = async (name: string, permissions: Array<{ action: string }>) => {
    const role = await utils.createRole({ name, description: name });
    roles.push(role);
    await utils.assignPermissionsToRole(role.id, permissions);

    const user = await utils.createUser({
      firstname: name,
      lastname: 'User',
      email: `${name}@strapi.io`,
      roles: [role.id],
    });
    users.push(user);

    return createAuthRequest({ strapi, userInfo: user });
  };

  const findStoredConfiguration = async () => {
    const res = await adminRq({ method: 'GET', url: configurationUrl });
    expect(res.statusCode).toBe(200);
    return res.body.data.component;
  };

  // The body the admin UI sends, with another page size
  const updateBody = ({ settings, metadatas, layouts }, pageSize: number) => ({
    settings: { ...settings, pageSize },
    metadatas,
    layouts,
  });

  beforeAll(async () => {
    await builder.addComponent(component).build();

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);
    adminRq = await createAuthRequest({ strapi });

    // Configuring a content type's view doesn't cover components
    withoutPermissionRq = await createRequestForRole('component-layout-denied', [
      { action: 'plugin::content-manager.collection-types.configure-view' },
    ]);
    withPermissionRq = await createRequestForRole('component-layout-allowed', [
      { action: 'plugin::content-manager.components.configure-layout' },
    ]);
  });

  afterAll(async () => {
    await utils.deleteUsersById(users.map(({ id }) => id));
    await utils.deleteRolesById(roles.map(({ id }) => id));

    await strapi.destroy();
    await builder.cleanup();
  });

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
