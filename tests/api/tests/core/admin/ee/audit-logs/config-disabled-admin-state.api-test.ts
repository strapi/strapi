import { afterEach, expect, test } from 'vitest';

import { scaffoldConfig, stopAllServers } from '@strapi/tests-shared';
import { describeEE, requireServerFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client } from '../../../../helpers';

/**
 * Each test boots its own app with its own `admin.auditLogs.enabled`, so the feature check runs
 * after that boot instead of in a `describeIfFeature` block.
 */

// The admin hides the audit-logs settings link, page and homepage widget from the config state that
// `/admin/license-limit-information` reports, since the license alone does not tell it.
describeEE('Audit logs config state for the admin', () => {
  let rq: Client;

  const boot = async (auditLogsEnabled: boolean | undefined) => {
    const { server } = await setupApp({
      name: 'audit-logs-config-state',
      scaffold(app) {
        if (auditLogsEnabled !== undefined) {
          scaffoldConfig(app, 'admin', { auditLogs: { enabled: auditLogsEnabled } });
        }
      },
    });
    await requireServerFeature(server, 'audit-logs');
    rq = await createAdminClient(server, SUPER_ADMIN);
  };

  const getAuditLogsState = async () => {
    const res = await rq.get('/admin/license-limit-information');

    expect(res.status).toBe(200);

    return res.body.data.auditLogs;
  };

  afterEach(stopAllServers);

  test.each([
    { config: undefined, enabled: true },
    { config: true, enabled: true },
    { config: false, enabled: false },
  ])(
    'reports auditLogs.enabled $enabled when admin.auditLogs.enabled is $config',
    async ({ config, enabled }) => {
      await boot(config);

      expect(await getAuditLogsState()).toEqual({ enabled });
    }
  );
});
