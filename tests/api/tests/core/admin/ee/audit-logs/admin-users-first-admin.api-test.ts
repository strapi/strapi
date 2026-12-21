import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

import { queryDb, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createClient, setupApp, type TestApp } from '../../../../helpers';
import { createRq, findAuditLogs, type Rq } from './utils/audit-logs';

let ctx: TestApp;

// Registering the first super admin needs an empty admin table: the app is seeded without any
// admin user.
beforeAll(async () => {
  ctx = await setupApp({
    name: 'audit-logs-first-admin',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/admin-users-first-admin.js'));
    },
    seed: {},
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'audit-logs',
  () => ctx?.server,
  'First super admin in audit logs (api)',
  () => {
    let rq: Rq;

    const findLogs = (action: string) => findAuditLogs(ctx.server, { action });

    beforeAll(() => {
      rq = createRq(createClient(ctx.server));
    });

    test('admin-user.create records the registration with an unknown actor', async () => {
      const res = await rq({
        url: '/admin/register-admin',
        method: 'POST',
        body: {
          email: 'first@accounts-audit.test',
          firstname: 'First',
          lastname: 'Admin',
          password: 'Password123',
        },
      });
      expect(res.statusCode).toBe(200);

      const superAdminRole = await queryDb<{ id: Data.ID }>(ctx.server, 'admin::role', 'findOne', {
        where: { code: 'strapi-super-admin' },
      });

      const logs = await findLogs('admin-user.create');
      expect(logs).toHaveLength(1);
      const [log] = logs;
      expect(log.user).toBeNull();
      expect(log.payload).toEqual({
        action: 'admin-user.create',
        date: expect.any(String),
        actor: { type: 'unknown' },
        origin: 'admin-panel',
        resource: {
          type: 'admin-user',
          id: res.body.data.user.id,
          email: 'first@accounts-audit.test',
        },
        details: {
          email: 'first@accounts-audit.test',
          firstname: 'First',
          lastname: 'Admin',
          roles: [superAdminRole.id],
          isActive: true,
        },
      });

      const serialized = JSON.stringify(log.payload);
      expect(serialized).not.toMatch(/"password":|resetPasswordToken|registrationToken|\$2[aby]\$/);
      expect(serialized).not.toContain('Password123');

      // The account service emits it without waiting: let the emit finish first.
      await vi.waitFor(
        async () => {
          expect(
            await runInServer(ctx.server, 'admin-users-first-admin', 'userCreatesInFlight')
          ).toBe(0);
        },
        { timeout: 5_000 }
      );
      expect(await findLogs('user.create')).toHaveLength(0);
    });
  }
);
