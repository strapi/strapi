import type { Data } from '@strapi/types';
import { afterAll, beforeAll, expect, test } from 'vitest';

import {
  queryDb,
  scaffoldConfig,
  startServer,
  stopAllServers,
  type Server,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import {
  createAdminClient,
  createClient,
  port,
  setupApp,
  SUPER_ADMIN,
  type TestApp,
} from '../../../../helpers';
import { createRq, type Rq } from './utils/audit-logs';

/**
 * A reboot stops the server and starts it again on the same database, with the
 * `admin.auditLogs.enabled` it writes in the app config.
 */

// Sorted, as `getRoleAuditLogActions` and `getTokenAuditLogActions` return them sorted
const AUDIT_LOG_ACTIONS = ['admin::audit-logs.export', 'admin::audit-logs.read'];

type PermissionLike = { action: string };
type SettingsPermission = { action: string; disabledByConfig?: boolean };

const pickAuditLogActions = (permissions: PermissionLike[]) =>
  permissions
    .map((permission) => permission.action)
    .filter((action) => AUDIT_LOG_ACTIONS.includes(action))
    .sort();

let ctx: TestApp;
let server: Server;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'audit-logs-config-disabled-permissions',
    scaffold(app) {
      scaffoldConfig(app, 'admin', {
        auditLogs: { enabled: true },
        secrets: { encryptionKey: 'test-encryption-key' },
      });
    },
  });
  server = ctx.server;
});

afterAll(stopAllServers);

// The audit-log actions follow the license only: turning `admin.auditLogs.enabled` off must keep
// the audit-log grants of custom roles and admin tokens (e.g. a SIEM integration), so they work
// again once the config is turned back on.
describeIfFeature(
  'audit-logs',
  () => server,
  'Audit log permissions across admin.auditLogs.enabled',
  () => {
    let rq: Rq;
    let customRoleId: Data.ID;
    let tokenId: Data.ID;
    let tokenAccessKey: string;

    const login = async () => {
      rq = createRq(await createAdminClient(server, SUPER_ADMIN));
    };

    const reboot = async (auditLogsEnabled: boolean) => {
      await server.stop();
      scaffoldConfig(ctx.app, 'admin', { auditLogs: { enabled: auditLogsEnabled } });
      server = await startServer(ctx.app, { port, database: ctx.database });
      await login();
    };

    const getRoleAuditLogActions = async (roleId: Data.ID) => {
      const res = await rq({ method: 'GET', url: `/admin/roles/${roleId}/permissions` });

      expect(res.statusCode).toBe(200);

      return pickAuditLogActions(res.body.data);
    };

    const getTokenAuditLogActions = async () => {
      const res = await rq({ method: 'GET', url: `/admin/admin-tokens/${tokenId}` });

      expect(res.statusCode).toBe(200);

      return pickAuditLogActions(res.body.data.adminPermissions);
    };

    const getAuditLogsWithToken = async () => {
      const tokenRq = createRq(createClient(server, { token: tokenAccessKey }));

      return tokenRq({ method: 'GET', url: '/admin/audit-logs' });
    };

    // Returns the `disabledByConfig` flag of each audit-log action of the permission editors layout
    const getAuditLogLayoutFlags = async () => {
      const res = await rq({ method: 'GET', url: '/admin/permissions' });

      expect(res.statusCode).toBe(200);

      const settings: SettingsPermission[] = res.body.data.sections.settings;

      return settings
        .filter((permission) => AUDIT_LOG_ACTIONS.includes(permission.action))
        .sort((a, b) => a.action.localeCompare(b.action))
        .map((permission) => ({
          action: permission.action,
          disabledByConfig: permission.disabledByConfig,
        }));
    };

    const getSuperAdminRoleId = async () => {
      const superAdminRole = await queryDb<{ id: Data.ID }>(server, 'admin::role', 'findOne', {
        where: { code: 'strapi-super-admin' },
      });

      return superAdminRole.id;
    };

    const expectGrantsKept = async () => {
      expect(await getRoleAuditLogActions(customRoleId)).toEqual(AUDIT_LOG_ACTIONS);
      expect(await getTokenAuditLogActions()).toEqual(AUDIT_LOG_ACTIONS);
      expect(await getRoleAuditLogActions(await getSuperAdminRoleId())).toEqual(AUDIT_LOG_ACTIONS);
    };

    beforeAll(async () => {
      await login();

      const roleRes = await rq({
        method: 'POST',
        url: '/admin/roles',
        body: { name: 'Audit log reader', description: 'Reads and exports audit logs' },
      });

      expect(roleRes.statusCode).toBe(201);
      customRoleId = roleRes.body.data.id;

      const assignRes = await rq({
        method: 'PUT',
        url: `/admin/roles/${customRoleId}/permissions`,
        body: {
          permissions: AUDIT_LOG_ACTIONS.map((action) => ({ action, subject: null })),
        },
      });

      expect(assignRes.statusCode).toBe(200);

      const tokenRes = await rq({
        method: 'POST',
        url: '/admin/admin-tokens',
        body: {
          name: 'audit-log-siem',
          adminPermissions: AUDIT_LOG_ACTIONS.map((action) => ({ action, subject: null })),
        },
      });

      expect(tokenRes.statusCode).toBe(201);
      tokenId = tokenRes.body.data.id;
      tokenAccessKey = tokenRes.body.data.accessKey;
    });

    test('a custom role and an admin token hold the audit-log grants while the config is on', async () => {
      await expectGrantsKept();
      expect((await getAuditLogsWithToken()).statusCode).toBe(200);
      expect(await getAuditLogLayoutFlags()).toEqual(
        AUDIT_LOG_ACTIONS.map((action) => ({ action, disabledByConfig: undefined }))
      );
    });

    test('booting with the config off keeps the audit-log grants of every role and admin token', async () => {
      await reboot(false);

      // Only the grants are checked here: with the config off at boot, the audit-log routes are
      // not mounted
      await expectGrantsKept();
    });

    test('booting with the config off marks the audit-log actions as disabled by config in the permission editors', async () => {
      expect(await getAuditLogLayoutFlags()).toEqual(
        AUDIT_LOG_ACTIONS.map((action) => ({ action, disabledByConfig: true }))
      );
    });

    test('booting with the config back on lets the admin token read the audit logs again', async () => {
      await reboot(true);

      await expectGrantsKept();
      expect((await getAuditLogsWithToken()).statusCode).toBe(200);
      expect(await getAuditLogLayoutFlags()).toEqual(
        AUDIT_LOG_ACTIONS.map((action) => ({ action, disabledByConfig: undefined }))
      );
    });
  }
);
