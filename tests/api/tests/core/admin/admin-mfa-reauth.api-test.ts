import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, scaffoldConfig, stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../helpers';
import {
  bearerFor,
  createRequest,
  createUser,
  MFA_MODEL,
  REAUTH_HEADER,
  REFRESH_COOKIE,
  requestStepUp,
  resetSharedMfaState,
  role,
  setCookieFor,
  setupMfaApp,
  superAdminLoginInfo,
  superAdminSession,
  totpFor,
  user as seededUser,
  waitForNextTotpStep,
  withStepUp,
  type LegacyRequest,
} from './utils/mfa';
import { createSoftwareAuthenticator } from './utils/software-authenticator';

const RP_ID = 'localhost';
const ORIGIN = 'http://localhost:1337';
const PASSWORD = 'Password123';

/**
 * `POST /admin/mfa/reauth` and the token it returns, over real HTTP: the method each kind of
 * account may use, what a token is bound to, that it is spent once and expires, and that an admin
 * API token can never obtain one. The consumers each have their own suite.
 */
describe('Admin MFA step-up re-authentication', { timeout: 300_000 }, () => {
  let ctx: TestApp;
  const http = () => createRequest(ctx.server);

  let rq: LegacyRequest; // super admin, authenticated
  let superHeaders: Record<string, string>;
  let editor: { id: number; email: string };
  let editorSecret: string;
  let editorCodes: string[] = [];

  const authenticator = createSoftwareAuthenticator({ rpId: RP_ID, origin: ORIGIN });

  const nextCode = () => {
    const code = editorCodes.shift();
    if (!code) throw new Error('test budget of recovery codes exhausted');
    return code;
  };

  /** A fresh login of `email`: its own login family. */
  const loginOf = (email: string) => bearerFor(ctx.server, email);

  const me = async (headers: Record<string, string>) =>
    (await http().get('/admin/mfa/me', { headers })).body.data;

  /** Spends a `mfa.recovery-codes.regenerate` token on the editor's account. */
  const regenerate = (headers: Record<string, string>) =>
    http().post('/admin/mfa/recovery-codes', { headers });

  /** The step-up rows of a user. */
  const stepUpRows = (userId: number) =>
    queryDb<any[]>(ctx.server, MFA_MODEL.stepUp, 'findMany', { where: { userId } });

  beforeAll(async () => {
    ctx = await setupMfaApp({
      name: 'admin-mfa-reauth',
      scaffold: (app) =>
        scaffoldConfig(app, 'admin', {
          auth: { mfa: { webauthn: { rpId: RP_ID, origins: [ORIGIN] } } },
        }),
      seed: {
        adminRoles: [role('mfa-reauth-editor')],
        adminUsers: [seededUser('mfa-reauth-editor@strapi.io', PASSWORD, ['mfa-reauth-editor'])],
      },
    });
    ({ rq, headers: superHeaders } = await superAdminSession(ctx.server));

    const superAdmin = await rq({ url: '/admin/users/me', method: 'GET' });
    await resetSharedMfaState(ctx.server, { userIds: [superAdmin.body.data.id] });

    [, editor] = ctx.seeded.adminUsers;
  });

  afterAll(stopAllServers);

  describe('an account with no factor and a local password', () => {
    test('is offered the password, and only the password', async () => {
      const headers = await loginOf(editor.email);

      expect(await me(headers)).toMatchObject({
        reauthMethods: ['password'],
        recentLoginUntil: null,
      });

      const totp = await requestStepUp(ctx.server, headers, 'mfa.enrol', '123456');
      expect(totp.statusCode).toBe(400);
      expect(totp.body.error.details).toEqual({ code: 'MFA_REAUTH_METHOD_NOT_ALLOWED' });

      const recent = await requestStepUp(ctx.server, headers, 'mfa.enrol', {
        method: 'recent-login',
      });
      expect(recent.statusCode).toBe(400);
      expect(recent.body.error.details).toEqual({ code: 'MFA_REAUTH_METHOD_NOT_ALLOWED' });

      const wrong = await requestStepUp(ctx.server, headers, 'mfa.enrol', {
        method: 'password',
        password: 'not-the-password',
      });
      expect(wrong.statusCode).toBe(400);
      expect(JSON.stringify(wrong.body)).toContain('Invalid credentials');
      expect(await stepUpRows(editor.id)).toHaveLength(0);

      const right = await requestStepUp(ctx.server, headers, 'mfa.enrol', {
        method: 'password',
        password: PASSWORD,
      });
      expect(right.statusCode).toBe(200);
      expect(right.body.data).toEqual({ reauthToken: expect.any(String), expiresIn: 90 });
      // Only the hash is stored
      const rows = await stepUpRows(editor.id);
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain(right.body.data.reauthToken);

      // And that token enrols
      const enrol = await http().post('/admin/mfa/enrol', {
        headers: { ...headers, [REAUTH_HEADER]: right.body.data.reauthToken },
      });
      expect(enrol.statusCode).toBe(200);
      editorSecret = enrol.body.data.secret;
      const verify = await http().post('/admin/mfa/enrol/verify', {
        headers,
        body: { code: totpFor(editorSecret) },
      });
      expect(verify.statusCode).toBe(200);
      editorCodes = verify.body.data.recoveryCodes;
    });

    test('a refresh rotation keeps the token: it belongs to the login, not the session row', async () => {
      // The super admin has no factor: a real login with a refresh cookie
      const login = await http().post('/admin/login', { body: superAdminLoginInfo });
      const cookie = setCookieFor(login, REFRESH_COOKIE)!.split(';')[0];
      const first = { Authorization: `Bearer ${login.body.data.token}` };

      const stepUp = await withStepUp(ctx.server, first, 'security-settings.downgrade', {
        method: 'password',
        password: superAdminLoginInfo.password,
      });

      const refreshed = await http().post('/admin/access-token', { headers: { Cookie: cookie } });
      expect(refreshed.statusCode).toBe(200);
      const rotated = {
        Authorization: `Bearer ${refreshed.body.data.token}`,
        [REAUTH_HEADER]: stepUp[REAUTH_HEADER],
      };

      const res = await http().put('/admin/security-settings', {
        headers: rotated,
        body: { trustedDevices: { enabled: true, days: 31 } },
      });
      expect(res.statusCode).toBe(200);
    });
  });

  describe('an enrolled account', () => {
    test('steps up with a second factor only, never with its password', async () => {
      const headers = await loginOf(editor.email);

      expect((await me(headers)).reauthMethods).toEqual(['totp', 'recovery']);

      const password = await requestStepUp(ctx.server, headers, 'mfa.disable', {
        method: 'password',
        password: PASSWORD,
      });
      expect(password.statusCode).toBe(400);
      expect(password.body.error.details).toEqual({ code: 'MFA_REAUTH_METHOD_NOT_ALLOWED' });

      const wrong = await requestStepUp(ctx.server, headers, 'mfa.disable', '000000');
      expect(wrong.statusCode).toBe(400);
      expect(wrong.body.error.details).toEqual({ code: 'MFA_INVALID_CODE' });

      // A recovery code is a recovery code: naming it a TOTP code does not let it through
      const misnamed = await requestStepUp(ctx.server, headers, 'mfa.disable', {
        method: 'totp',
        code: editorCodes[0],
      });
      expect(misnamed.statusCode).toBe(400);

      expect((await requestStepUp(ctx.server, headers, 'mfa.disable', nextCode())).statusCode).toBe(
        200
      );

      await waitForNextTotpStep();
      expect(
        (await requestStepUp(ctx.server, headers, 'mfa.disable', totpFor(editorSecret))).statusCode
      ).toBe(200);
    });

    test('a token is spent once, and only on the action it names', async () => {
      const headers = await loginOf(editor.email);

      // Without the header the request names what it needs
      const bare = await regenerate(headers);
      expect(bare.statusCode).toBe(400);
      expect(bare.body.error.details).toEqual({ code: 'MFA_REAUTH_REQUIRED' });

      const forDisable = await withStepUp(ctx.server, headers, 'mfa.disable', nextCode());
      const wrongAction = await regenerate(forDisable);
      expect(wrongAction.statusCode).toBe(403);
      expect(wrongAction.body.error.details).toEqual({ code: 'MFA_REAUTH_INVALID' });

      const stepUp = await withStepUp(
        ctx.server,
        headers,
        'mfa.recovery-codes.regenerate',
        nextCode()
      );
      const spent = await regenerate(stepUp);
      expect(spent.statusCode).toBe(200);
      editorCodes = spent.body.data.recoveryCodes;

      const again = await regenerate(stepUp);
      expect(again.statusCode).toBe(403);
      expect(again.body.error.details).toEqual({ code: 'MFA_REAUTH_INVALID' });
    });

    test('a token belongs to its user and its login', async () => {
      const headers = await loginOf(editor.email);
      const stepUp = await withStepUp(
        ctx.server,
        headers,
        'mfa.recovery-codes.regenerate',
        nextCode()
      );
      const token = { [REAUTH_HEADER]: stepUp[REAUTH_HEADER] };

      // Another login of the same user
      const otherLogin = await regenerate({ ...(await loginOf(editor.email)), ...token });
      expect(otherLogin.statusCode).toBe(403);
      expect(otherLogin.body.error.details).toEqual({ code: 'MFA_REAUTH_INVALID' });

      // Still usable by the login that obtained it
      const spent = await regenerate(stepUp);
      expect(spent.statusCode).toBe(200);
      editorCodes = spent.body.data.recoveryCodes;

      // Another user: an enrolment token of the editor does not enrol anyone else
      const other = await createUser(ctx.server, 'mfa-reauth-other@strapi.io', PASSWORD, [
        'mfa-reauth-editor',
      ]);
      const enrolToken = await withStepUp(ctx.server, headers, 'mfa.enrol', nextCode());
      const asOther = await http().post('/admin/mfa/enrol', {
        headers: { ...(await loginOf(other.email)), [REAUTH_HEADER]: enrolToken[REAUTH_HEADER] },
      });
      expect(asOther.statusCode).toBe(403);
      expect(asOther.body.error.details).toEqual({ code: 'MFA_REAUTH_INVALID' });
      expect(
        await queryDb(ctx.server, MFA_MODEL.factor, 'count', { where: { userId: other.id } })
      ).toBe(0);
    });

    test('a token expires after 90 seconds', async () => {
      const headers = await loginOf(editor.email);
      const stepUp = await withStepUp(
        ctx.server,
        headers,
        'mfa.recovery-codes.regenerate',
        nextCode()
      );

      // Ninety seconds later, without waiting for them
      await queryDb(ctx.server, MFA_MODEL.stepUp, 'updateMany', {
        where: { userId: editor.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      const res = await regenerate(stepUp);
      expect(res.statusCode).toBe(403);
      expect(res.body.error.details).toEqual({ code: 'MFA_REAUTH_INVALID' });
    });

    test('a token for another user names its subject', async () => {
      const target = await createUser(ctx.server, 'mfa-reauth-target@strapi.io', PASSWORD, [
        'mfa-reauth-editor',
      ]);
      const bystander = await createUser(ctx.server, 'mfa-reauth-bystander@strapi.io', PASSWORD, [
        'mfa-reauth-editor',
      ]);
      const superStepUp = (subjectId?: number) =>
        withStepUp(
          ctx.server,
          superHeaders,
          'mfa.users.passkeys.remove',
          { method: 'password', password: superAdminLoginInfo.password },
          { subjectId }
        );

      // An action on another user needs its subject, and an action on oneself takes none
      const noSubject = await requestStepUp(ctx.server, superHeaders, 'mfa.users.passkeys.remove', {
        method: 'password',
        password: superAdminLoginInfo.password,
      });
      expect(noSubject.statusCode).toBe(400);
      const withSubject = await requestStepUp(
        ctx.server,
        superHeaders,
        'mfa.disable',
        { method: 'password', password: superAdminLoginInfo.password },
        { subjectId: target.id }
      );
      expect(withSubject.statusCode).toBe(400);

      // Removing a user's passkeys: an action on another user that sends no email
      const removePasskeys = (id: number, headers: Record<string, string>) =>
        rq({ url: `/admin/mfa/users/${id}/passkeys/remove`, method: 'POST', headers });

      const forBystander = await removePasskeys(target.id, await superStepUp(bystander.id));
      expect(forBystander.statusCode).toBe(403);
      expect(forBystander.body.error.details).toEqual({ code: 'MFA_REAUTH_INVALID' });

      expect((await removePasskeys(target.id, await superStepUp(target.id))).statusCode).toBe(204);
    });
  });

  describe('a passkey', () => {
    test('steps up with a real assertion, on a ceremony bound to the login', async () => {
      // Register the software authenticator first
      const headers = await loginOf(editor.email);
      const add = await withStepUp(ctx.server, headers, 'mfa.passkeys.add', nextCode());
      const registration = await http().post('/admin/mfa/passkeys/options', { headers: add });
      expect(registration.statusCode).toBe(200);
      const registered = await http().post('/admin/mfa/passkeys', {
        headers: add,
        body: {
          name: 'Software key',
          registration: authenticator.register(registration.body.data),
        },
      });
      expect(registered.statusCode).toBe(200);

      expect((await me(headers)).reauthMethods).toEqual(['passkey', 'totp', 'recovery']);

      const options = await http().post('/admin/mfa/reauth/options', { headers });
      expect(options.statusCode).toBe(200);
      const { challengeToken } = options.body.data;

      // The ceremony is not a login challenge
      const asLogin = await http().post('/admin/login/mfa/webauthn', {
        body: { challengeToken, assertion: authenticator.authenticate(options.body.data.options) },
      });
      expect(asLogin.statusCode).toBe(400);

      // Nor does it belong to another login of the same user
      const fromAnotherLogin = await requestStepUp(
        ctx.server,
        await loginOf(editor.email),
        'mfa.recovery-codes.regenerate',
        {
          method: 'passkey',
          challengeToken,
          assertion: authenticator.authenticate(options.body.data.options),
        }
      );
      expect(fromAnotherLogin.statusCode).toBe(400);

      const fresh = await http().post('/admin/mfa/reauth/options', { headers });
      const stepUp = await withStepUp(ctx.server, headers, 'mfa.recovery-codes.regenerate', {
        method: 'passkey',
        challengeToken: fresh.body.data.challengeToken,
        assertion: authenticator.authenticate(fresh.body.data.options),
      });
      const res = await regenerate(stepUp);
      expect(res.statusCode).toBe(200);
      editorCodes = res.body.data.recoveryCodes;
    });

    test('an account whose only factor is a passkey steps up with it', async () => {
      const headers = await loginOf(editor.email);
      await waitForNextTotpStep();
      const removed = await http().post('/admin/mfa/totp/remove', {
        headers: await withStepUp(ctx.server, headers, 'mfa.totp.remove', totpFor(editorSecret)),
      });
      expect(removed.statusCode).toBe(204);

      expect((await me(headers)).reauthMethods).toEqual(['passkey', 'recovery']);

      const options = await http().post('/admin/mfa/reauth/options', { headers });
      const stepUp = await withStepUp(ctx.server, headers, 'mfa.recovery-codes.regenerate', {
        method: 'passkey',
        challengeToken: options.body.data.challengeToken,
        assertion: authenticator.authenticate(options.body.data.options),
      });
      const res = await regenerate(stepUp);
      expect(res.statusCode).toBe(200);
      editorCodes = res.body.data.recoveryCodes;
    });
  });

  describe('an account with no local password (SSO only)', () => {
    let sso: { id: number; email: string };

    beforeAll(async () => {
      sso = await createUser(ctx.server, 'mfa-reauth-sso@strapi.io', PASSWORD, [
        'strapi-super-admin',
      ]);
      await queryDb(ctx.server, 'admin::user', 'update', {
        where: { id: sso.id },
        data: { password: null },
      });
    });

    test('steps up with a login under five minutes old, and relaxes the settings with it', async () => {
      const headers = await loginOf(sso.email);

      const status = await me(headers);
      expect(status.reauthMethods).toEqual(['recent-login']);
      expect(new Date(status.recentLoginUntil).getTime()).toBeGreaterThan(Date.now());

      const password = await requestStepUp(ctx.server, headers, 'security-settings.downgrade', {
        method: 'password',
        password: PASSWORD,
      });
      expect(password.statusCode).toBe(400);

      // The dead end of an all-SSO organisation is gone: an SSO-only admin can relax the settings
      const res = await http().put('/admin/security-settings', {
        headers: await withStepUp(ctx.server, headers, 'security-settings.downgrade', {
          method: 'recent-login',
        }),
        body: { trustedDevices: { enabled: true, days: 32 } },
      });
      expect(res.statusCode).toBe(200);
    });

    test('is told to sign in again once the login is older', async () => {
      const headers = await loginOf(sso.email);
      const sixMinutesAgo = new Date(Date.now() - 6 * 60 * 1000);
      await queryDb(ctx.server, 'admin::session', 'updateMany', {
        where: { userId: String(sso.id) },
        data: { createdAt: sixMinutesAgo, metadata: { loginAt: sixMinutesAgo.toISOString() } },
      });

      expect(await me(headers)).toMatchObject({ reauthMethods: [], recentLoginUntil: null });

      const res = await requestStepUp(ctx.server, headers, 'security-settings.downgrade', {
        method: 'recent-login',
      });
      expect(res.statusCode).toBe(403);
      expect(res.body.error.details).toEqual({ code: 'MFA_REAUTH_STALE_LOGIN' });
      expect(await stepUpRows(sso.id)).toHaveLength(0);
    });
  });

  test('an admin API token can neither obtain a step-up nor start a passkey step-up', async () => {
    const created = await rq({
      url: '/admin/admin-tokens',
      method: 'POST',
      body: {
        name: 'mfa-reauth-token',
        adminPermissions: [
          { action: 'admin::users.read', subject: null, conditions: [], properties: {} },
        ],
      },
    });
    expect(created.statusCode).toBe(201);
    const token = createRequest(ctx.server, { token: created.body.data.accessKey });
    const superAdmin = await rq({ url: '/admin/users/me', method: 'GET' });
    const rowsBefore = (await stepUpRows(superAdmin.body.data.id)).length;

    const reauth = await token.post('/admin/mfa/reauth', {
      body: {
        action: 'security-settings.downgrade',
        method: 'password',
        password: superAdminLoginInfo.password,
      },
    });
    expect(reauth.statusCode).toBe(403);
    expect(reauth.body.data ?? null).toBeNull();
    expect(await stepUpRows(superAdmin.body.data.id)).toHaveLength(rowsBefore);

    const options = await token.post('/admin/mfa/reauth/options', {});
    expect(options.statusCode).toBe(403);
  });
});
