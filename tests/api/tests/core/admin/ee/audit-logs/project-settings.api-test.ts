import fs from 'node:fs';
import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';

import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../../helpers';
import { createRq, deleteAuditLogs, findAuditLogs, type Rq } from './utils/audit-logs';

const LOGO_PATH = path.join(__dirname, '../../fixtures/logo.png');

const actingAdmin = {
  email: 'project-settings-audit-actor@test.com',
  firstname: 'Project',
  lastname: 'Actor',
  password: 'Password123',
};

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'audit-logs-project-settings',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/project-settings.js'));
    },
    // Requests run as an admin of our own: with only the default super admin in the
    // database, asserting the actor would prove nothing.
    seed: { adminUsers: [SUPER_ADMIN, { ...actingAdmin, roles: ['strapi-super-admin'] }] },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'audit-logs',
  () => ctx?.server,
  'Project settings in audit logs (api)',
  () => {
    let rq: Rq;
    let actingAdminId: Data.ID;

    const setProjectSettings = (value: Record<string, unknown>) =>
      runInServer(ctx.server, 'project-settings', 'setProjectSettings', value);

    const findLogs = () => findAuditLogs(ctx.server, { action: 'project-settings.update' });

    const clearAuditLogs = () => deleteAuditLogs(ctx.server);

    const toFormData = (fields: Record<string, string | File>) => {
      const formData = new FormData();
      for (const [name, value] of Object.entries(fields)) {
        formData.append(name, value);
      }
      return formData;
    };

    const postSettings = async (fields: Record<string, string | File>) => {
      const res = await rq({
        url: '/admin/project-settings',
        method: 'POST',
        formData: toFormData(fields),
      });
      expect(res.statusCode).toBe(200);
    };

    const uploadMenuLogo = () =>
      postSettings({
        menuLogo: new File([fs.readFileSync(LOGO_PATH)], 'logo.png', { type: 'image/png' }),
      });

    const expectOneRow = async (changes: Record<string, unknown>) => {
      const logs = await findLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].user?.id).toBe(actingAdminId);
      expect(logs[0].payload).toEqual({
        action: 'project-settings.update',
        date: expect.any(String),
        actor: {
          type: 'admin-user',
          user: { id: actingAdminId, email: actingAdmin.email, name: 'Project Actor' },
        },
        origin: 'admin-panel',
        resource: { type: 'project-settings' },
        details: { changes },
      });

      const stored = JSON.stringify(logs[0].payload);
      expect(stored).not.toContain('/uploads/');
      expect(stored).not.toContain('"hash"');
      expect(stored).not.toContain(actingAdmin.password);
    };

    beforeAll(async () => {
      actingAdminId = ctx.seeded.adminUsers.find((user) => user.email === actingAdmin.email)!.id;
      rq = createRq(await createAdminClient(ctx.server, actingAdmin));
    });

    beforeEach(async () => {
      await setProjectSettings({ menuLogo: null, authLogo: null });
      await clearAuditLogs();
    });

    test('records an uploaded logo by file name', async () => {
      await uploadMenuLogo();

      await expectOneRow({ menuLogo: { before: null, after: 'logo.png' } });
    });

    test('records a reset logo as null', async () => {
      await uploadMenuLogo();
      await clearAuditLogs();

      await postSettings({ menuLogo: 'null' });

      await expectOneRow({ menuLogo: { before: 'logo.png', after: null } });
    });

    test('records a new upload of a file with the same name', async () => {
      await uploadMenuLogo();
      await clearAuditLogs();

      await uploadMenuLogo();

      await expectOneRow({ menuLogo: { before: 'logo.png', after: 'logo.png' } });
    });

    test('writes no row when no logo changes', async () => {
      await uploadMenuLogo();
      await clearAuditLogs();

      // Resets the auth logo, which is already empty, and keeps the menu logo.
      await postSettings({ authLogo: 'null' });

      expect(await findLogs()).toHaveLength(0);
    });

    test('writes no row for an unknown field', async () => {
      const res = await rq({
        url: '/admin/project-settings',
        method: 'POST',
        formData: toFormData({ unknown: 'value' }),
      });
      expect(res.statusCode).toBe(400);

      expect(await findLogs()).toHaveLength(0);
    });
  }
);
