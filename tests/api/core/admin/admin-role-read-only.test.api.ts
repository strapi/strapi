import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';
import type { Core } from '@strapi/types';

/**
 * Plugins make some roles read-only with `unstable_addReadOnlyReasons` on
 * `admin::form-extensions`. Core shows the reason and refuses changes to those roles.
 */
describe('Read-only roles (api)', () => {
  let strapi: Core.Strapi;
  let rq: Awaited<ReturnType<typeof createAuthRequest>>;
  let utils: ReturnType<typeof createUtils>;

  const prefix = 'read_only_roles_test';
  const reason = 'Shared roles are edited in the Control center.';
  const roleIds: number[] = [];
  const userIds: number[] = [];
  let sharedRoleId: number;
  let ownRoleId: number;
  const pluginStepEntityIds: unknown[] = [];
  // Turns the plugin's reason lookup into one that fails, as a broken plugin would
  let failReasonLookup = false;
  // What each reason call got from the request: the user's id and what their ability allows
  const reasonContexts: Array<{ userId: unknown; canReadRoles: unknown }> = [];

  const createRole = async (name: string) => {
    const res = await rq({ method: 'POST', url: '/admin/roles', body: { name } });
    roleIds.push(res.body.data.id);

    return res.body.data.id as number;
  };

  beforeAll(async () => {
    strapi = await createStrapiInstance();
    rq = await createAuthRequest({ strapi });
    utils = createUtils(strapi);

    strapi.service('admin::form-extensions').unstable_addReadOnlyReasons('role', {
      spaces: async ({
        entityId,
        user,
        ability,
      }: {
        entityId: number;
        user?: { id: number };
        ability?: { can: (action: string) => boolean };
      }) => {
        reasonContexts.push({
          userId: user?.id,
          canReadRoles: ability?.can?.('admin::roles.read'),
        });

        if (failReasonLookup) {
          throw new Error('The space lookup failed');
        }

        const role = await strapi.db.query('admin::role').findOne({ where: { id: entityId } });

        return role?.name.startsWith(`${prefix}_shared`) ? reason : null;
      },
    });

    sharedRoleId = await createRole(`${prefix}_shared`);
    ownRoleId = await createRole(`${prefix}_own`);

    // A plugin step that must never run for a read-only role
    strapi.service('admin::form-extensions').unstable_addInputParams('role', {
      'read-only-probe': {
        validate: ({ entityId }: { entityId?: number }) => {
          pluginStepEntityIds.push(entityId);
        },
      },
    });
  });

  afterAll(async () => {
    await utils.deleteUsersById(userIds);
    await utils.deleteRolesById(roleIds);
    await strapi.destroy();
  });

  test('marks read-only roles in the list and on their own, and only them', async () => {
    const list = await rq({ method: 'GET', url: '/admin/roles' });
    const shared = list.body.data.find((role: { id: number }) => role.id === sharedRoleId);
    const own = list.body.data.find((role: { id: number }) => role.id === ownRoleId);

    expect(shared).toMatchObject({ readOnly: true, readOnlyReason: reason });
    expect(own).not.toHaveProperty('readOnly');
    expect(own).not.toHaveProperty('readOnlyReason');

    const one = await rq({ method: 'GET', url: `/admin/roles/${sharedRoleId}` });

    expect(one.body.data).toMatchObject({
      id: sharedRoleId,
      readOnly: true,
      readOnlyReason: reason,
    });
  });

  test('refuses to update a read-only role or its permissions', async () => {
    const update = await rq({
      method: 'PUT',
      url: `/admin/roles/${sharedRoleId}`,
      body: { name: `${prefix}_shared_renamed` },
    });
    const permissions = await rq({
      method: 'PUT',
      url: `/admin/roles/${sharedRoleId}/permissions`,
      body: { permissions: [] },
    });

    expect(update.statusCode).toBe(400);
    expect(update.body.error.message).toBe(reason);
    expect(permissions.statusCode).toBe(400);
    expect(permissions.body.error.message).toBe(reason);

    const one = await rq({ method: 'GET', url: `/admin/roles/${sharedRoleId}` });
    expect(one.body.data.name).toBe(`${prefix}_shared`);
  });

  test('refuses new permissions on a read-only role and keeps the ones it has', async () => {
    const before = await rq({ method: 'GET', url: `/admin/roles/${sharedRoleId}/permissions` });
    const res = await rq({
      method: 'PUT',
      url: `/admin/roles/${sharedRoleId}/permissions`,
      body: { permissions: [{ action: 'admin::users.read', subject: null, conditions: [] }] },
    });
    const after = await rq({ method: 'GET', url: `/admin/roles/${sharedRoleId}/permissions` });

    expect(res.statusCode).toBe(400);
    expect(res.body.error.message).toBe(reason);
    expect(after.body.data).toEqual(before.body.data);
  });

  test('refuses to delete a read-only role, alone or in a batch', async () => {
    const deleteOne = await rq({ method: 'DELETE', url: `/admin/roles/${sharedRoleId}` });
    const deleteMany = await rq({
      method: 'POST',
      url: '/admin/roles/batch-delete',
      body: { ids: [ownRoleId, sharedRoleId] },
    });

    expect(deleteOne.statusCode).toBe(400);
    expect(deleteOne.body.error.message).toBe(reason);
    expect(deleteMany.statusCode).toBe(400);
    expect(deleteMany.body.error.message).toBe(reason);

    // The batch deleted nothing, not even the role that is not read-only
    for (const id of [sharedRoleId, ownRoleId]) {
      const one = await rq({ method: 'GET', url: `/admin/roles/${id}` });
      expect(one.statusCode).toBe(200);
    }
  });

  test('still answers that a read-only role is assigned to users before giving the reason', async () => {
    const assignedRoleId = await createRole(`${prefix}_shared_assigned`);
    const user = await utils.createUser({
      email: 'read-only-roles-assigned@test.com',
      firstname: 'Assigned',
      lastname: 'User',
      isActive: true,
      roles: [assignedRoleId],
    });
    userIds.push(user.id);

    const role = await rq({ method: 'GET', url: `/admin/roles/${assignedRoleId}` });
    expect(role.body.data).toMatchObject({ readOnly: true, readOnlyReason: reason });

    const deleteOne = await rq({ method: 'DELETE', url: `/admin/roles/${assignedRoleId}` });
    const deleteMany = await rq({
      method: 'POST',
      url: '/admin/roles/batch-delete',
      body: { ids: [assignedRoleId] },
    });

    // Core's own checks on the role come first, as the docs promise
    for (const res of [deleteOne, deleteMany]) {
      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toBe('Some roles are still assigned to some users');
    }
  });

  const noBody = () => undefined;

  test.each([
    ['GET', '/admin/roles', noBody],
    ['GET', '/admin/roles/:id', noBody],
    ['PUT', '/admin/roles/:id', () => ({ name: 'x' })],
    ['PUT', '/admin/roles/:id/permissions', () => ({ permissions: [] })],
    ['DELETE', '/admin/roles/:id', noBody],
    ['POST', '/admin/roles/batch-delete', (id: number) => ({ ids: [id] })],
  ] as const)(
    'gives the reason the user and ability of the request on %s %s',
    async (method, url, body) => {
      const me = await rq({ method: 'GET', url: '/admin/users/me' });
      reasonContexts.length = 0;

      await rq({ method, url: url.replace(':id', String(sharedRoleId)), body: body(sharedRoleId) });

      expect(reasonContexts.length).toBeGreaterThan(0);
      for (const context of reasonContexts) {
        expect(context).toEqual({ userId: me.body.data.id, canReadRoles: true });
      }
    }
  );

  test('refuses a read-only role before any plugin step runs', async () => {
    pluginStepEntityIds.length = 0;

    await rq({ method: 'PUT', url: `/admin/roles/${sharedRoleId}`, body: { name: 'x' } });
    await rq({ method: 'PUT', url: `/admin/roles/${ownRoleId}`, body: { name: `${prefix}_own` } });

    expect(pluginStepEntityIds).toEqual([ownRoleId]);
  });

  test('lets other roles change as before', async () => {
    const update = await rq({
      method: 'PUT',
      url: `/admin/roles/${ownRoleId}`,
      body: { name: `${prefix}_own_renamed` },
    });

    expect(update.statusCode).toBe(200);
    expect(update.body.data.name).toBe(`${prefix}_own_renamed`);
  });

  test('answers 500 and changes nothing when the plugin lookup fails', async () => {
    failReasonLookup = true;

    try {
      const list = await rq({ method: 'GET', url: '/admin/roles' });
      const update = await rq({
        method: 'PUT',
        url: `/admin/roles/${ownRoleId}`,
        body: { name: `${prefix}_own_while_broken` },
      });

      expect(list.statusCode).toBe(500);
      expect(update.statusCode).toBe(500);
    } finally {
      failReasonLookup = false;
    }

    const one = await rq({ method: 'GET', url: `/admin/roles/${ownRoleId}` });
    expect(one.body.data.name).not.toBe(`${prefix}_own_while_broken`);
  });

  test('still refuses the Super Admin role with its own message', async () => {
    const superAdmin = await utils.getSuperAdminRole();
    const res = await rq({
      method: 'PUT',
      url: `/admin/roles/${superAdmin.id}`,
      body: { name: 'x' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.body.error.message).toBe("Super admin can't be edited.");
  });
});
