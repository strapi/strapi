import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';

import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature, requireServerFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../../helpers';
import { createRq, deleteAuditLogs, findAuditLogs, type Rq } from './utils/audit-logs';

const actingAdmin = {
  email: 'sso-settings-audit-actor@test.com',
  firstname: 'SSO',
  lastname: 'Actor',
  password: 'Password123',
};

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'audit-logs-sso-settings',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/sso-settings.js'));
    },
    seed: {
      adminRoles: [
        { name: 'sso-audit-role-a', code: 'sso-audit-role-a', description: '' },
        { name: 'sso-audit-role-b', code: 'sso-audit-role-b', description: '' },
      ],
      // Requests run as an admin of our own: with only the default super admin in the
      // database, asserting the actor would prove nothing.
      adminUsers: [SUPER_ADMIN, { ...actingAdmin, roles: ['strapi-super-admin'] }],
    },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'audit-logs',
  () => ctx?.server,
  'SSO settings in audit logs (api)',
  () => {
    let rq: Rq;
    let actingAdminId: Data.ID;
    let roleA: { id: Data.ID };
    let roleB: { id: Data.ID };

    const baseOptions = { autoRegister: false, defaultRole: null, ssoLockedRoles: [] as Data.ID[] };

    const expectedActor = () => ({
      type: 'admin-user',
      user: { id: actingAdminId, email: actingAdmin.email, name: 'SSO Actor' },
    });

    const findLogs = () => findAuditLogs(ctx.server, { action: 'sso-settings.update' });

    const clearAuditLogs = () => deleteAuditLogs(ctx.server);

    const putOptions = (body: Record<string, unknown>) =>
      rq({ url: '/admin/providers/options', method: 'PUT', body });

    const updateOptions = async (body: Record<string, unknown>) => {
      const res = await putOptions(body);
      expect(res.statusCode).toBe(200);
    };

    const expectOneRow = async (changes: Record<string, unknown>) => {
      const logs = await findLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].user?.id).toBe(actingAdminId);
      expect(logs[0].payload).toEqual({
        action: 'sso-settings.update',
        date: expect.any(String),
        actor: expectedActor(),
        origin: 'admin-panel',
        resource: { type: 'sso-settings' },
        details: { changes },
      });
      expect(JSON.stringify(logs[0].payload)).not.toContain(actingAdmin.password);
    };

    const expectNoRow = async () => {
      expect(await findLogs()).toHaveLength(0);
    };

    beforeAll(async () => {
      // The route only exists when the licence includes SSO.
      await requireServerFeature(ctx.server, 'sso');

      actingAdminId = ctx.seeded.adminUsers.find((user) => user.email === actingAdmin.email)!.id;
      roleA = ctx.seeded.adminRoles.find((role) => role.code === 'sso-audit-role-a')!;
      roleB = ctx.seeded.adminRoles.find((role) => role.code === 'sso-audit-role-b')!;

      rq = createRq(await createAdminClient(ctx.server, actingAdmin));
    });

    beforeEach(async () => {
      await runInServer(ctx.server, 'sso-settings', 'setProviders', baseOptions);
      await clearAuditLogs();
    });

    test('records a change to autoRegister', async () => {
      await updateOptions({ ...baseOptions, autoRegister: true, defaultRole: roleA.id });

      await expectOneRow({
        autoRegister: { before: false, after: true },
        defaultRole: { before: null, after: roleA.id },
      });
    });

    test('records a change to defaultRole', async () => {
      await updateOptions({ ...baseOptions, defaultRole: roleA.id });

      await expectOneRow({ defaultRole: { before: null, after: roleA.id } });
    });

    test('records a change to ssoLockedRoles', async () => {
      await updateOptions({ ...baseOptions, ssoLockedRoles: [roleA.id, roleB.id] });

      await expectOneRow({ ssoLockedRoles: { before: [], after: [roleA.id, roleB.id] } });
    });

    test('records ssoLockedRoles sorted, whatever the request order', async () => {
      const [low, high] = [roleA.id, roleB.id].sort((a, b) => Number(a) - Number(b));
      await updateOptions({ ...baseOptions, ssoLockedRoles: [high, low] });

      await expectOneRow({ ssoLockedRoles: { before: [], after: [low, high] } });
    });

    test('records role ids sent as strings as numbers', async () => {
      await updateOptions({
        ...baseOptions,
        defaultRole: String(roleA.id),
        ssoLockedRoles: [String(roleB.id)],
      });

      await expectOneRow({
        defaultRole: { before: null, after: roleA.id },
        ssoLockedRoles: { before: [], after: [roleB.id] },
      });
    });

    test('writes no row when nothing changed', async () => {
      await updateOptions(baseOptions);

      await expectNoRow();
    });

    test('writes no row when ssoLockedRoles are only reordered', async () => {
      await updateOptions({ ...baseOptions, ssoLockedRoles: [roleA.id, roleB.id] });
      await clearAuditLogs();

      await updateOptions({ ...baseOptions, ssoLockedRoles: [roleB.id, roleA.id] });

      await expectNoRow();
    });

    test('writes no row when ssoLockedRoles goes from empty to null', async () => {
      await updateOptions({ ...baseOptions, ssoLockedRoles: null });

      await expectNoRow();
    });

    test('writes no row on a rejected update', async () => {
      const res = await putOptions({ ...baseOptions, defaultRole: 9999 });
      expect(res.statusCode).toBe(400);

      await expectNoRow();
    });
  }
);
