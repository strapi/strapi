import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, expect, test } from 'vitest';

import { stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import type { TestApp } from '../../../helpers';
import {
  createRequest,
  REAUTH_HEADER,
  setupMfaApp,
  superAdminLoginInfo,
  superAdminSession,
  withStepUp,
} from '../utils/mfa';

/**
 * `PUT /admin/providers/options` with two-factor authentication on: the SSO-locked roles decide who
 * is exempt from it, so a save refuses an admin API token and spends a
 * `sso.providers.options.update` step-up. With the feature off, `provider-options.api-test.ts`
 * covers the route unchanged.
 */
let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupMfaApp({ name: 'admin-mfa-provider-options' });
});

afterAll(stopAllServers);

describeIfFeature(
  'sso',
  () => ctx?.server,
  'SSO provider options with two-factor authentication on',
  () => {
    const http = () => createRequest(ctx.server);
    const body = { autoRegister: false, defaultRole: null, ssoLockedRoles: [] };
    let headers: Record<string, string>;

    const stepUp = () =>
      withStepUp(ctx.server, headers, 'sso.providers.options.update', {
        method: 'password',
        password: superAdminLoginInfo.password,
      });

    beforeAll(async () => {
      ({ headers } = await superAdminSession(ctx.server));
    });

    test('a save is refused without a step-up', async () => {
      const res = await http().put('/admin/providers/options', { headers, body });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.details).toEqual({ code: 'MFA_REAUTH_REQUIRED' });
    });

    test('a step-up for another action is refused', async () => {
      const other = await withStepUp(ctx.server, headers, 'security-settings.downgrade', {
        method: 'password',
        password: superAdminLoginInfo.password,
      });

      const res = await http().put('/admin/providers/options', { headers: other, body });

      expect(res.statusCode).toBe(403);
      expect(res.body.error.details).toEqual({ code: 'MFA_REAUTH_INVALID' });
    });

    test('an invalid body does not spend the step-up, and the token saves once', async () => {
      const withToken = await stepUp();

      const invalid = await http().put('/admin/providers/options', {
        headers: withToken,
        body: { ...body, ssoLockedRoles: '1' },
      });
      expect(invalid.statusCode).toBe(400);

      const saved = await http().put('/admin/providers/options', {
        headers: withToken,
        body: { ...body, autoRegister: true, defaultRole: 1 },
      });
      expect(saved.statusCode).toBe(200);
      expect(saved.body.data).toMatchObject({ autoRegister: true, defaultRole: 1 });

      const replay = await http().put('/admin/providers/options', { headers: withToken, body });
      expect(replay.statusCode).toBe(403);
      expect(replay.body.error.details).toEqual({ code: 'MFA_REAUTH_INVALID' });
    });

    test('an admin API token is refused', async () => {
      const created = await http().post('/admin/admin-tokens', {
        headers,
        body: {
          name: `sso-${randomUUID()}`,
          adminPermissions: [
            { action: 'admin::provider-login.read', subject: null, conditions: [], properties: {} },
            {
              action: 'admin::provider-login.update',
              subject: null,
              conditions: [],
              properties: {},
            },
          ],
        },
      });
      expect(created.statusCode).toBe(201);
      const token = createRequest(ctx.server, { token: created.body.data.accessKey });

      const res = await token.put('/admin/providers/options', {
        body,
        headers: { [REAUTH_HEADER]: 'unused' },
      });

      expect(res.statusCode).toBe(403);
      expect(res.body.error.message).toBe(
        'This action needs an interactive admin session, not an API token'
      );
    });
  }
);
