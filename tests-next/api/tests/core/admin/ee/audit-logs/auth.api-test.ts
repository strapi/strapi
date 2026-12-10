import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { queryDb, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature, requireServerFeature } from '@strapi/tests-shared/vitest';

import { createClient, setupApp, type TestApp } from '../../../../helpers';
import {
  createRq,
  deleteAuditLogs,
  findAuditLogs,
  type AuditLog,
  type Rq,
} from './utils/audit-logs';

const PROVIDER = 'fake-sso';

/** What the fake SSO provider of server/auth.js answers: a profile, or an error message. */
type FakeOutcome = { error: string } | { profile: Record<string, unknown> | null };

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'audit-logs-auth',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/auth.js'));
    },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'audit-logs',
  () => ctx?.server,
  'Authentication events in audit logs (api)',
  () => {
    let publicRq: Rq;
    let editorRoleId: Data.ID;

    const password = 'Password123';
    const unknownActor = { type: 'unknown' };

    const findLogs = (action: string) => findAuditLogs(ctx.server, { action });

    // The local login emits after its response, once the account lookup is done
    const waitForLogs = async (action: string, count = 1, attempts = 30) => {
      for (let i = 0; i < attempts; i += 1) {
        const logs = await findLogs(action);
        if (logs.length >= count) {
          return logs;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 100);
        });
      }
      return findLogs(action);
    };

    const authErrors = () =>
      runInServer<{ emitted: number; inFlight: number }>(ctx.server, 'auth', 'authErrors');

    // Failed logins emit without waiting: wait until every emitted event is handled
    const waitForAuthErrorsHandled = async (emitted: number) => {
      await vi.waitFor(
        async () => {
          expect(await authErrors()).toEqual({ emitted, inFlight: 0 });
        },
        { timeout: 5_000 }
      );
    };

    const expectNoSecret = (log: Pick<AuditLog, 'payload'>, ...values: string[]) => {
      const serialized = JSON.stringify(log.payload);
      expect(serialized).not.toMatch(
        /"password":|"error":|"message":|"stack":|resetPasswordToken|registrationToken|\$2[aby]\$/
      );
      for (const value of values) {
        expect(serialized).not.toContain(value);
      }
    };

    const setSsoSettings = async (providers: Record<string, unknown>) => {
      await runInServer(ctx.server, 'auth', 'setSsoSettings', providers);
    };

    const createAccount = async (email: string, overrides: Record<string, unknown> = {}) =>
      runInServer<{ id: Data.ID; email: string }>(ctx.server, 'auth', 'createUser', {
        email,
        firstname: 'Ana',
        lastname: 'Doe',
        password,
        isActive: true,
        roles: [editorRoleId],
        ...overrides,
      });

    const login = (email: string, pass: string) =>
      publicRq({ url: '/admin/login', method: 'POST', body: { email, password: pass } });

    const ssoLogin = async (outcome: FakeOutcome) => {
      await runInServer(ctx.server, 'auth', 'setOutcome', outcome);
      return publicRq({ url: `/admin/connect/${PROVIDER}`, method: 'GET' });
    };

    const restoreServer = async () => {
      await runInServer(ctx.server, 'auth', 'restore');
    };

    const failedLogin = (
      reason: string,
      provider: string,
      account?: { id: Data.ID; email: string }
    ) => ({
      action: 'admin.auth.error',
      date: expect.any(String),
      actor: unknownActor,
      origin: 'admin-panel',
      outcome: 'failure',
      ...(account
        ? { resource: { type: 'admin-user', id: account.id, email: account.email } }
        : {}),
      details: { provider, reason },
    });

    const deleteTestUsers = async () => {
      await queryDb(ctx.server, 'admin::user', 'deleteMany', {
        where: { email: { $endsWith: '@auth-audit.test' } },
      });
    };

    beforeAll(async () => {
      // The connect route only exists when the licence includes SSO.
      await requireServerFeature(ctx.server, 'sso');

      publicRq = createRq(createClient(ctx.server));

      const editorRole = await queryDb<{ id: Data.ID }>(ctx.server, 'admin::role', 'findOne', {
        where: { code: 'strapi-editor' },
      });
      editorRoleId = editorRole.id;
    });

    beforeEach(async () => {
      await deleteTestUsers();
      await setSsoSettings({});
      await deleteAuditLogs(ctx.server);
    });

    describe('admin.auth.error, local login', () => {
      test('records a wrong password with the account found by lowercased email', async () => {
        const account = await createAccount('ana@auth-audit.test');

        const res = await login('ANA@auth-audit.test', 'wrong-password-hunter2');
        expect(res.statusCode).toBe(400);

        const [log, ...rest] = await waitForLogs('admin.auth.error');
        expect(rest).toHaveLength(0);
        expect(log.user).toBeNull();
        expect(log.payload).toEqual(failedLogin('invalid_credentials', 'local', account));
        expectNoSecret(log, 'wrong-password-hunter2', 'Invalid credentials');
      });

      test('records nothing for an email with no account', async () => {
        const account = await createAccount('ana@auth-audit.test');
        const { emitted } = await authErrors();

        expect((await login('nobody@auth-audit.test', password)).statusCode).toBe(400);
        expect((await login(account.email, 'wrong')).statusCode).toBe(400);

        await waitForAuthErrorsHandled(emitted + 2);
        const logs = await findLogs('admin.auth.error');
        expect(logs).toHaveLength(1);
        expect(logs[0].payload.resource).toEqual({
          type: 'admin-user',
          id: account.id,
          email: account.email,
        });
      });

      test('records the right password on an inactive account as account_inactive', async () => {
        const account = await createAccount('ana@auth-audit.test', { isActive: false });

        expect((await login(account.email, password)).statusCode).toBe(400);

        const [log] = await waitForLogs('admin.auth.error');
        expect(log.payload).toEqual(failedLogin('account_inactive', 'local', account));
        expectNoSecret(log, password);
      });

      test('records a login on an SSO-locked role as login_not_allowed', async () => {
        const account = await createAccount('ana@auth-audit.test');
        await setSsoSettings({ ssoLockedRoles: [String(editorRoleId)] });

        expect((await login(account.email, password)).statusCode).toBe(401);

        const [log] = await waitForLogs('admin.auth.error');
        expect(log.payload).toEqual(failedLogin('login_not_allowed', 'local', account));
        expectNoSecret(log, password);
      });

      test('records an unexpected error without its message', async () => {
        const account = await createAccount('ana@auth-audit.test');
        await runInServer(
          ctx.server,
          'auth',
          'breakCheckCredentials',
          'db said: password hunter2 for ana@auth-audit.test'
        );

        try {
          expect((await login(account.email, password)).statusCode).toBe(501);
        } finally {
          await restoreServer();
        }

        const [log] = await waitForLogs('admin.auth.error');
        expect(log.payload).toEqual(failedLogin('unexpected_error', 'local', account));
        expectNoSecret(log, 'hunter2', 'db said');
      });
    });

    describe('admin.auth.error, SSO login', () => {
      test('records a deactivated account as account_inactive', async () => {
        const account = await createAccount('ana@auth-audit.test', { isActive: false });

        const res = await ssoLogin({ profile: { email: account.email } });
        expect(res.statusCode).toBe(302);

        const [log, ...rest] = await waitForLogs('admin.auth.error');
        expect(rest).toHaveLength(0);
        expect(log.payload).toEqual(failedLogin('account_inactive', PROVIDER, account));
        expectNoSecret(log, 'Deactivated user');
      });

      test('records a new user with auto-registration off, without a resource', async () => {
        await ssoLogin({ profile: { email: 'new@auth-audit.test', username: 'new' } });

        const [log, ...rest] = await waitForLogs('admin.auth.error');
        expect(rest).toHaveLength(0);
        expect(log.payload).toEqual(failedLogin('sso_registration_disabled', PROVIDER));
        expectNoSecret(log, 'new@auth-audit.test');
      });

      test('records a default role that does not exist as sso_role_misconfigured', async () => {
        await setSsoSettings({ autoRegister: true, defaultRole: 987654 });

        await ssoLogin({ profile: { email: 'new@auth-audit.test', username: 'new' } });

        const [log, ...rest] = await waitForLogs('admin.auth.error');
        expect(rest).toHaveLength(0);
        expect(log.payload).toEqual(failedLogin('sso_role_misconfigured', PROVIDER));
      });

      test('records a session that cannot be created with an unknown actor and the account', async () => {
        const account = await createAccount('ana@auth-audit.test');
        await runInServer(
          ctx.server,
          'auth',
          'failNextRefreshToken',
          'session store down for ana@auth-audit.test'
        );

        try {
          const res = await ssoLogin({ profile: { email: account.email } });
          expect(res.statusCode).toBe(302);
          expect(res.headers.location).toMatch(/error/);
        } finally {
          await restoreServer();
        }

        const [log, ...rest] = await waitForLogs('admin.auth.error');
        expect(rest).toHaveLength(0);
        expect(log.user).toBeNull();
        expect(log.payload).toEqual(failedLogin('unexpected_error', PROVIDER, account));
        expectNoSecret(log, 'session store down');
        expect(await findLogs('admin.auth.success')).toHaveLength(0);
      });

      test('redirects without waiting for a slow listener, and still records the row', async () => {
        const account = await createAccount('ana@auth-audit.test', { isActive: false });
        await runInServer(ctx.server, 'auth', 'addSlowListener', {
          event: 'admin.auth.error',
          ms: 2000,
        });

        try {
          await runInServer(ctx.server, 'auth', 'setOutcome', {
            profile: { email: account.email },
          });
          const start = Date.now();
          const res = await publicRq({ url: `/admin/connect/${PROVIDER}`, method: 'GET' });
          expect(res.statusCode).toBe(302);
          expect(Date.now() - start).toBeLessThan(1000);

          const [log] = await waitForLogs('admin.auth.error', 1, 40);
          expect(log.payload).toEqual(failedLogin('account_inactive', PROVIDER, account));
        } finally {
          await restoreServer();
        }
      });

      test('records nothing for a connection with no valid profile', async () => {
        const { emitted } = await authErrors();
        const providerError = await ssoLogin({ error: 'idp unreachable' });
        const noEmail = await ssoLogin({ profile: { username: 'new' } });

        expect(providerError.statusCode).toBe(302);
        expect(noEmail.statusCode).toBe(302);
        await waitForAuthErrorsHandled(emitted + 2);
        expect(await findLogs('admin.auth.error')).toHaveLength(0);
      });
    });

    describe('admin.auth.autoRegistration', () => {
      test('records the new admin as actor and resource, with the provider and roles', async () => {
        await setSsoSettings({ autoRegister: true, defaultRole: editorRoleId });

        const res = await ssoLogin({
          profile: { email: 'new@auth-audit.test', firstname: 'New', lastname: 'Admin' },
        });
        expect(res.statusCode).toBe(302);

        const created = await queryDb<{ id: Data.ID; email: string } | null>(
          ctx.server,
          'admin::user',
          'findOne',
          { where: { email: 'new@auth-audit.test' } }
        );
        expect(created).not.toBeNull();

        const [log, ...rest] = await waitForLogs('admin.auth.autoRegistration');
        expect(rest).toHaveLength(0);
        expect(log.user?.id).toBe(created?.id);
        expect(log.payload).toEqual({
          action: 'admin.auth.autoRegistration',
          date: expect.any(String),
          actor: {
            type: 'admin-user',
            user: { id: created?.id, email: 'new@auth-audit.test', name: 'New Admin' },
          },
          origin: 'admin-panel',
          resource: { type: 'admin-user', id: created?.id, email: 'new@auth-audit.test' },
          details: { provider: PROVIDER, roles: [editorRoleId] },
        });
        expectNoSecret(log);

        // admin-user.create runs before ctx.state.user is set, so its actor is unknown.
        const [createLog] = await findLogs('admin-user.create');
        expect(createLog.payload.actor).toEqual(unknownActor);
        expect(await findLogs('admin.auth.error')).toHaveLength(0);
      });

      test('is recorded when a slow listener runs and the session then fails', async () => {
        await setSsoSettings({ autoRegister: true, defaultRole: editorRoleId });
        await runInServer(ctx.server, 'auth', 'addSlowListener', {
          event: 'admin.auth.autoRegistration',
          ms: 300,
        });
        await runInServer(ctx.server, 'auth', 'failNextRefreshToken', 'session store down');

        try {
          const res = await ssoLogin({
            profile: { email: 'new@auth-audit.test', firstname: 'New', lastname: 'Admin' },
          });
          expect(res.statusCode).toBe(302);
        } finally {
          await restoreServer();
        }

        const created = await queryDb<{ id: Data.ID; email: string }>(
          ctx.server,
          'admin::user',
          'findOne',
          { where: { email: 'new@auth-audit.test' } }
        );

        const [log, ...rest] = await waitForLogs('admin.auth.autoRegistration');
        expect(rest).toHaveLength(0);
        expect(log.payload.actor).toEqual({
          type: 'admin-user',
          user: { id: created.id, email: 'new@auth-audit.test', name: 'New Admin' },
        });

        const [failure] = await waitForLogs('admin.auth.error');
        expect(failure.payload).toEqual(failedLogin('unexpected_error', PROVIDER, created));
      });
    });
  }
);
