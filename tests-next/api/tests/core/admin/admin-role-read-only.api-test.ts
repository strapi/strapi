import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type Method,
  type TestApp,
} from '../../helpers';

/**
 * Plugins make some roles read-only with `unstable_addReadOnlyReasons` on
 * `admin::form-extensions`. Core shows the reason and refuses changes to those roles.
 */
describe('Read-only roles (api)', () => {
  let ctx: TestApp;
  let client: Client;

  const prefix = 'read_only_roles_test';
  const reason = 'Shared roles are edited in the Control center.';
  let sharedRoleId: Data.ID;
  let ownRoleId: Data.ID;

  const rq = ({ method, url, body }: { method: Method; url: string; body?: unknown }) =>
    client.request(url, { method, body });

  const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
    runInServer<T>(ctx.server, 'admin-role-read-only', action, args);

  const createRole = async (name: string) => {
    const res = await rq({ method: 'POST', url: '/admin/roles', body: { name } });
    expect(res.status).toBe(201);

    return res.body.data.id as Data.ID;
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-role-read-only',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/admin-role-read-only.js'));
      },
    });
    client = await createAdminClient(ctx.server, SUPER_ADMIN);

    await run('addReadOnlyReasons', { prefix, reason });

    sharedRoleId = await createRole(`${prefix}_shared`);
    ownRoleId = await createRole(`${prefix}_own`);

    // A plugin step that must never run for a read-only role
    await run('addPluginStep');
  });

  afterAll(stopAllServers);

  test('marks read-only roles in the list and on their own, and only them', async () => {
    const list = await rq({ method: 'GET', url: '/admin/roles' });
    const shared = list.body.data.find((role: { id: Data.ID }) => role.id === sharedRoleId);
    const own = list.body.data.find((role: { id: Data.ID }) => role.id === ownRoleId);

    expect(shared).toMatchObject({ readOnly: true, readOnlyReason: reason });
    expect(own).toBeDefined();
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

    expect(update.status).toBe(400);
    expect(update.body.error.message).toBe(reason);
    expect(permissions.status).toBe(400);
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

    expect(res.status).toBe(400);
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

    expect(deleteOne.status).toBe(400);
    expect(deleteOne.body.error.message).toBe(reason);
    expect(deleteMany.status).toBe(400);
    expect(deleteMany.body.error.message).toBe(reason);

    // The batch deleted nothing, not even the role that is not read-only
    for (const id of [sharedRoleId, ownRoleId]) {
      const one = await rq({ method: 'GET', url: `/admin/roles/${id}` });
      expect(one.status).toBe(200);
    }
  });

  test('still answers that a read-only role is assigned to users before giving the reason', async () => {
    const assignedRoleId = await createRole(`${prefix}_shared_assigned`);
    const user = await rq({
      method: 'POST',
      url: '/admin/users',
      body: {
        email: 'read-only-roles-assigned@test.com',
        firstname: 'Assigned',
        lastname: 'User',
        roles: [assignedRoleId],
      },
    });
    expect(user.status).toBe(201);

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
      expect(res.status).toBe(400);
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
    ['POST', '/admin/roles/batch-delete', (id: Data.ID) => ({ ids: [id] })],
  ] as const)(
    'gives the reason the user and ability of the request on %s %s',
    async (method, url, body) => {
      const me = await rq({ method: 'GET', url: '/admin/users/me' });
      await run('takeReasonContexts');

      await rq({ method, url: url.replace(':id', String(sharedRoleId)), body: body(sharedRoleId) });

      const reasonContexts = await run<unknown[]>('takeReasonContexts');
      expect(reasonContexts.length).toBeGreaterThan(0);
      for (const context of reasonContexts) {
        expect(context).toEqual({ userId: me.body.data.id, canReadRoles: true });
      }
    }
  );

  test('refuses a read-only role before any plugin step runs', async () => {
    await run('takePluginStepEntityIds');

    await rq({ method: 'PUT', url: `/admin/roles/${sharedRoleId}`, body: { name: 'x' } });
    await rq({ method: 'PUT', url: `/admin/roles/${ownRoleId}`, body: { name: `${prefix}_own` } });

    expect(await run('takePluginStepEntityIds')).toEqual([ownRoleId]);
  });

  test('lets other roles change as before', async () => {
    const update = await rq({
      method: 'PUT',
      url: `/admin/roles/${ownRoleId}`,
      body: { name: `${prefix}_own_renamed` },
    });

    expect(update.status).toBe(200);
    expect(update.body.data.name).toBe(`${prefix}_own_renamed`);
  });

  test('answers 500 and changes nothing when the plugin lookup fails', async () => {
    await run('setFailReasonLookup', { fail: true });

    try {
      const list = await rq({ method: 'GET', url: '/admin/roles' });
      const update = await rq({
        method: 'PUT',
        url: `/admin/roles/${ownRoleId}`,
        body: { name: `${prefix}_own_while_broken` },
      });

      expect(list.status).toBe(500);
      expect(update.status).toBe(500);
    } finally {
      await run('setFailReasonLookup', { fail: false });
    }

    const one = await rq({ method: 'GET', url: `/admin/roles/${ownRoleId}` });
    expect(one.body.data.name).not.toBe(`${prefix}_own_while_broken`);
  });

  test('still refuses the Super Admin role with its own message', async () => {
    const roles = await rq({ method: 'GET', url: '/admin/roles' });
    const superAdmin = roles.body.data.find(
      (role: { code: string }) => role.code === 'strapi-super-admin'
    );
    expect(superAdmin).toBeDefined();

    const res = await rq({
      method: 'PUT',
      url: `/admin/roles/${superAdmin.id}`,
      body: { name: 'x' },
    });

    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe("Super admin can't be edited.");
  });
});
