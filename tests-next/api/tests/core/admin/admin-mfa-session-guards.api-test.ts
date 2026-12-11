import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { scaffoldConfig, stopAllServers } from '@strapi/tests-shared';

import { adminLogin, type TestApp } from '../../helpers';
import {
  bearerFor,
  createRequest,
  createUser,
  resetSharedMfaState,
  setSecuritySettings,
  setupMfaApp,
  superAdminLoginInfo,
  superAdminSession,
  totpFor,
  waitForNextTotpStep,
  withStepUp,
  writeUserState,
  type LegacyRequest,
} from './utils/mfa';
import { createSoftwareAuthenticator } from './utils/software-authenticator';

const RP_ID = 'localhost';
const ORIGIN = 'http://localhost:1337';
const PASSWORD = 'Password123';
const SUPER_ADMIN = 'strapi-super-admin';

/**
 * Where two-factor authentication meets the other ways into an account, over real HTTP:
 *
 * - an admin API token cannot reach the two-factor routes, the step-up or the security settings;
 * - an admin API token stops working while its owner is locked out of two-factor, and works again
 *   once the owner is unlocked;
 * - setting up or replacing an authenticator signs out every other device of the account, and
 *   keeps the one that did it. Adding a passkey does not.
 */
describe('Admin MFA session guards', { timeout: 300_000 }, () => {
  let ctx: TestApp;
  const http = () => createRequest(ctx.server);

  let rq: LegacyRequest; // super admin, a real login
  let superHeaders: Record<string, string>;
  let superAdminId: number;

  const authenticator = createSoftwareAuthenticator({ rpId: RP_ID, origin: ORIGIN });

  const createAccount = (label: string, roles: string[] = []) =>
    createUser(ctx.server, `${label}-${randomUUID()}@strapi.io`, PASSWORD, roles);

  /** A real password login: a device of its own, as a browser gets. */
  const loginHeaders = async (email: string) => ({
    Authorization: `Bearer ${await adminLogin(ctx.server, email, PASSWORD)}`,
  });

  /** Whether the session behind `headers` still authenticates. */
  const statusOf = async (headers: Record<string, string>) =>
    (await http().get('/admin/users/me', { headers })).statusCode;

  /** An admin token owned by the user signed in with `headers`. */
  const createAdminToken = async (headers: Record<string, string>) => {
    const res = await http().post('/admin/admin-tokens', {
      headers,
      body: {
        name: `guard-${randomUUID()}`,
        adminPermissions: [
          { action: 'admin::users.read', subject: null, conditions: [], properties: {} },
        ],
      },
    });
    expect(res.statusCode).toBe(201);
    return createRequest(ctx.server, { token: res.body.data.accessKey });
  };

  beforeAll(async () => {
    ctx = await setupMfaApp({
      name: 'admin-mfa-session-guards',
      scaffold: (app) =>
        scaffoldConfig(app, 'admin', {
          auth: { mfa: { webauthn: { rpId: RP_ID, origins: [ORIGIN] } } },
        }),
    });
    ({ rq, headers: superHeaders } = await superAdminSession(ctx.server));
    superAdminId = (await rq({ url: '/admin/users/me', method: 'GET' })).body.data.id;
    await resetSharedMfaState(ctx.server, { userIds: [superAdminId] });
  });

  afterAll(stopAllServers);

  describe('an admin API token', () => {
    let token: LegacyRequest;

    beforeAll(async () => {
      token = await createAdminToken(superHeaders);
    });

    test('still reaches the routes it holds a permission for', async () => {
      expect((await token.get('/admin/users')).statusCode).toBe(200);
    });

    test.each([
      ['GET', '/admin/mfa/me'],
      ['GET', '/admin/mfa/passkeys'],
      ['GET', '/admin/mfa/trusted-devices'],
      ['POST', '/admin/mfa/reauth/options'],
      ['GET', '/admin/security-settings'],
      ['PUT', '/admin/security-settings'],
    ])('is refused with a 403 on %s %s', async (method, url) => {
      const res = await token({ method, url });

      expect(res.statusCode).toBe(403);
      expect(res.body.error.name).toBe('PolicyError');
    });

    test('cannot obtain a step-up, even with the owner password', async () => {
      const res = await token.post('/admin/mfa/reauth', {
        body: {
          action: 'security-settings.downgrade',
          method: 'password',
          password: superAdminLoginInfo.password,
        },
      });

      expect(res.statusCode).toBe(403);
      expect(res.body.data ?? null).toBeNull();
    });

    test('the same routes answer the owner session', async () => {
      expect((await http().get('/admin/mfa/me', { headers: superHeaders })).statusCode).toBe(200);
      expect(
        (await http().get('/admin/security-settings', { headers: superHeaders })).statusCode
      ).toBe(200);
    });
  });

  describe('an admin API token whose owner is locked out of two-factor', () => {
    test('is refused while the owner is locked and works again once they are unlocked', async () => {
      const owner = await createAccount('token-owner', [SUPER_ADMIN]);
      const token = await createAdminToken(await bearerFor(ctx.server, owner.email));
      expect((await token.get('/admin/users')).statusCode).toBe(200);

      // The owner missed the enrolment deadline of a required policy
      await setSecuritySettings(ctx.server, {
        mfa: { mode: 'required', graceDays: 7 },
        trustedDevices: { enabled: true, days: 30 },
        passkeys: { enabled: true },
      });
      await writeUserState(ctx.server, owner.id, {
        graceUntil: new Date(Date.now() - 60_000),
        lockedAt: new Date(),
      });

      try {
        const locked = await token.get('/admin/users');
        expect(locked.statusCode).toBe(401);

        const unlock = await http().post(`/admin/mfa/users/${owner.id}/unlock`, {
          headers: await withStepUp(
            ctx.server,
            superHeaders,
            'mfa.users.unlock',
            { method: 'password', password: superAdminLoginInfo.password },
            { subjectId: owner.id }
          ),
        });
        expect(unlock.statusCode).toBe(204);

        expect((await token.get('/admin/users')).statusCode).toBe(200);
      } finally {
        await resetSharedMfaState(ctx.server);
      }
    });

    test('a lock that login would ignore does not stop the token', async () => {
      const owner = await createAccount('token-owner-optional', [SUPER_ADMIN]);
      const token = await createAdminToken(await bearerFor(ctx.server, owner.email));

      // Optional mode, no role required: a stored lock is stale, login clears it
      await writeUserState(ctx.server, owner.id, { lockedAt: new Date() });

      expect((await token.get('/admin/users')).statusCode).toBe(200);
    });
  });

  describe('setting up an authenticator', () => {
    let email: string;
    let current: Record<string, string>;
    let recoveryCodes: string[] = [];

    const nextCode = () => {
      const code = recoveryCodes.shift();
      if (!code) throw new Error('test budget of recovery codes exhausted');
      return code;
    };

    /** Starts and completes an enrolment from `current`, returning the verify response. */
    const enrolFrom = async (proof: Parameters<typeof withStepUp>[3]) => {
      const enrol = await http().post('/admin/mfa/enrol', {
        headers: await withStepUp(ctx.server, current, 'mfa.enrol', proof),
      });
      expect(enrol.statusCode).toBe(200);
      return http().post('/admin/mfa/enrol/verify', {
        headers: current,
        body: { code: totpFor(enrol.body.data.secret) },
      });
    };

    beforeAll(async () => {
      ({ email } = await createAccount('enrolling'));
    });

    test('for the first time signs out the other devices and keeps this one', async () => {
      current = await loginHeaders(email);
      const otherBrowser = await loginHeaders(email);
      const otherDevice = await bearerFor(ctx.server, email);
      expect(await statusOf(otherBrowser)).toBe(200);
      expect(await statusOf(otherDevice)).toBe(200);

      const verify = await enrolFrom({ method: 'password', password: PASSWORD });
      expect(verify.statusCode).toBe(200);
      expect(verify.body.data.replaced).toBe(false);
      recoveryCodes = verify.body.data.recoveryCodes;

      expect(await statusOf(current)).toBe(200);
      expect(await statusOf(otherBrowser)).toBe(401);
      expect(await statusOf(otherDevice)).toBe(401);
    });

    test('adding a passkey signs nobody out', async () => {
      const otherDevice = await bearerFor(ctx.server, email);

      const add = await withStepUp(ctx.server, current, 'mfa.passkeys.add', nextCode());
      const options = await http().post('/admin/mfa/passkeys/options', { headers: add });
      expect(options.statusCode).toBe(200);
      const registered = await http().post('/admin/mfa/passkeys', {
        headers: add,
        body: { name: 'Software key', registration: authenticator.register(options.body.data) },
      });
      expect(registered.statusCode).toBe(200);

      expect(await statusOf(current)).toBe(200);
      expect(await statusOf(otherDevice)).toBe(200);
    });

    test('replacing the authenticator signs out the other devices and keeps this one', async () => {
      const otherDevice = await bearerFor(ctx.server, email);
      expect(await statusOf(otherDevice)).toBe(200);

      // A TOTP step is spent per account: the new app's first code must come from a later step
      await waitForNextTotpStep();
      const verify = await enrolFrom(nextCode());
      expect(verify.statusCode).toBe(200);
      expect(verify.body.data.replaced).toBe(true);

      expect(await statusOf(current)).toBe(200);
      expect(await statusOf(otherDevice)).toBe(401);
    });
  });
});
