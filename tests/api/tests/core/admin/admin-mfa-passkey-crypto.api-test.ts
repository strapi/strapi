import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, scaffoldConfig, stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../helpers';
import {
  createRequest,
  createSuperAdminRequest,
  MFA_MODEL,
  readUserState,
  resetSharedMfaState,
  role,
  setCookieFor,
  setupMfaApp,
  totpFor,
  TRUST_COOKIE,
  user as seededUser,
  withStepUp,
} from './utils/mfa';
import { createSoftwareAuthenticator } from './utils/software-authenticator';

const RP_ID = 'localhost';
const ORIGIN = 'http://localhost:1337';
/** A recognisable AAGUID, as a synced platform authenticator would report one. */
const AAGUID_HEX = 'adce000235bcc60a648b0b25f1f05503';
const AAGUID = 'adce0002-35bc-c60a-648b-0b25f1f05503';

/**
 * Passkeys against real cryptography. Every unit test mocks `@simplewebauthn/server`'s
 * verification, and the only real ceremonies were two Chromium e2e journeys, so a library upgrade
 * that changed behaviour rather than shape would pass CI. Here a software authenticator produces
 * real attestation and assertion responses, and the server verifies them for real -- including
 * the refusals: a replayed counter, a foreign origin, a foreign relying party, a duplicate
 * credential.
 */
describe('Admin MFA: passkeys verified against real cryptography', () => {
  let ctx: TestApp;
  /** Anonymous requests: `createRequest({ strapi })` of the old suite. */
  const http = () => createRequest(ctx.server);

  let user: { id: number; email: string };
  let recoveryCodes: string[] = [];
  let superAdminId: number;
  let headers: Record<string, string>;
  const password = 'Password123';
  const authenticator = createSoftwareAuthenticator({
    rpId: RP_ID,
    origin: ORIGIN,
    aaguid: new Uint8Array(Buffer.from(AAGUID_HEX, 'hex')),
    backupEligible: true,
    backedUp: true,
  });

  const login = () => http().post('/admin/login', { body: { email: user.email, password } });

  /** A fresh challenge and the passkey options issued against it. */
  const passkeyChallenge = async () => {
    const challenge = await login();
    const { challengeToken } = challenge.body.data;
    const options = await http().post('/admin/login/mfa/webauthn/options', {
      body: { challengeToken },
    });
    expect(options.statusCode).toBe(200);
    return { challengeToken, options: options.body.data };
  };

  const verifyAssertion = (challengeToken: string, assertion: unknown, extra = {}) =>
    http().post('/admin/login/mfa/webauthn', {
      body: { challengeToken, assertion, ...extra },
    });

  beforeAll(async () => {
    ctx = await setupMfaApp({
      name: 'admin-mfa-passkey-crypto',
      // The relying party the software authenticator signs for, read on each request
      scaffold: (app) =>
        scaffoldConfig(app, 'admin', {
          auth: { mfa: { webauthn: { rpId: RP_ID, origins: [ORIGIN] } } },
        }),
      seed: {
        adminRoles: [role('mfa-passkey-crypto-editor')],
        adminUsers: [
          seededUser('mfa-passkey-crypto@strapi.io', password, ['mfa-passkey-crypto-editor']),
        ],
      },
    });
    const rq = await createSuperAdminRequest(ctx.server);

    const me = await rq({ url: '/admin/users/me', method: 'GET' });
    superAdminId = me.body.data.id;
    await resetSharedMfaState(ctx.server, { userIds: [superAdminId] });

    [, user] = ctx.seeded.adminUsers;

    // The v1 profile starts every account with an authenticator app, so enrol it first.
    const first = await login();
    headers = { Authorization: `Bearer ${first.body.data.token}` };
    const enrol = await http().post('/admin/mfa/enrol', {
      headers: await withStepUp(ctx.server, headers, 'mfa.enrol', { method: 'password', password }),
    });
    const verify = await http().post('/admin/mfa/enrol/verify', {
      body: { code: totpFor(enrol.body.data.secret) },
      headers,
    });
    recoveryCodes = verify.body.data.recoveryCodes;
  });

  afterAll(stopAllServers);

  test('registers a real credential, and stores its public key', async () => {
    const stepUp = await withStepUp(
      ctx.server,
      headers,
      'mfa.passkeys.add',
      recoveryCodes.shift()!
    );
    const options = await http().post('/admin/mfa/passkeys/options', { headers: stepUp });
    expect(options.statusCode).toBe(200);

    const registered = await http().post('/admin/mfa/passkeys', {
      body: { name: 'Software key', registration: authenticator.register(options.body.data) },
      headers: stepUp,
    });
    expect(registered.statusCode).toBe(200);
    expect(registered.body.data.name).toBe('Software key');

    const row = await queryDb<any>(ctx.server, MFA_MODEL.factor, 'findOne', {
      where: { userId: user.id, type: 'passkey' },
    });
    expect(row.credentialId).toBe(authenticator.credentialId);
    expect(row.publicKey).toEqual(expect.any(String));
    // The authenticator details, from the verified attestation
    expect(row).toMatchObject({
      aaguid: AAGUID,
      deviceType: 'multiDevice',
      backupEligible: true,
      backedUp: true,
    });

    // The WebAuthn user handle is the account's stored random one, not its database id
    const handle = options.body.data.user.id;
    expect((await readUserState(ctx.server, user.id))?.webauthnUserHandle).toBe(handle);
    expect(Buffer.from(handle, 'base64url')).toHaveLength(32);
    expect(Buffer.from(handle, 'base64url').toString('utf8')).not.toBe(String(user.id));
  });

  test('refuses to register the same authenticator twice', async () => {
    const stepUp = await withStepUp(
      ctx.server,
      headers,
      'mfa.passkeys.add',
      recoveryCodes.shift()!
    );
    const options = await http().post('/admin/mfa/passkeys/options', { headers: stepUp });

    const again = await http().post('/admin/mfa/passkeys', {
      body: { name: 'Same key', registration: authenticator.register(options.body.data) },
      headers: stepUp,
    });

    expect(again.statusCode).toBe(400);
    expect(
      await queryDb(ctx.server, MFA_MODEL.factor, 'count', {
        where: { userId: user.id, type: 'passkey' },
      })
    ).toBe(1);
  });

  test('a real assertion completes the login challenge', async () => {
    const { challengeToken, options } = await passkeyChallenge();

    const res = await verifyAssertion(challengeToken, authenticator.authenticate(options));

    expect(res.statusCode).toBe(200);
    expect(res.body.data.token).toEqual(expect.any(String));
  });

  test('the trust grant is factor-agnostic: a passkey login can trust the browser', async () => {
    const { challengeToken, options } = await passkeyChallenge();

    const res = await verifyAssertion(challengeToken, authenticator.authenticate(options), {
      trustDevice: true,
    });

    expect(res.statusCode).toBe(200);
    expect(setCookieFor(res, TRUST_COOKIE)).toBeDefined();
  });

  test('the user handle stays the same across ceremonies', async () => {
    const options = await http().post('/admin/mfa/passkeys/options', {
      headers: await withStepUp(ctx.server, headers, 'mfa.passkeys.add', recoveryCodes.shift()!),
    });

    expect(options.body.data.user.id).toBe(
      (await readUserState(ctx.server, user.id))?.webauthnUserHandle
    );
  });

  test('refuses an assertion carrying another user handle', async () => {
    const { challengeToken, options } = await passkeyChallenge();

    const res = await verifyAssertion(
      challengeToken,
      authenticator.authenticate(options, {
        userHandle: Buffer.from('another-account').toString('base64url'),
      })
    );

    expect(res.statusCode).toBe(400);
    expect(res.body.data?.token).toBeUndefined();
  });

  test('accepts an assertion that carries no user handle', async () => {
    const { challengeToken, options } = await passkeyChallenge();

    const res = await verifyAssertion(
      challengeToken,
      authenticator.authenticate(options, { userHandle: null })
    );

    expect(res.statusCode).toBe(200);
  });

  /** A signature counter that does not advance is the mark of a cloned authenticator. */
  test('refuses an assertion whose counter went backwards', async () => {
    const { challengeToken, options } = await passkeyChallenge();

    const res = await verifyAssertion(
      challengeToken,
      authenticator.authenticate(options, { counter: 1 })
    );

    expect(res.statusCode).toBe(400);
    expect(res.body.data?.token).toBeUndefined();
  });

  test('refuses an assertion made for another origin', async () => {
    const { challengeToken, options } = await passkeyChallenge();

    const res = await verifyAssertion(
      challengeToken,
      authenticator.authenticate(options, { origin: 'https://evil.example' })
    );

    expect(res.statusCode).toBe(400);
  });

  test('refuses an assertion made for another relying party', async () => {
    const { challengeToken, options } = await passkeyChallenge();

    const res = await verifyAssertion(
      challengeToken,
      authenticator.authenticate(options, { rpId: 'evil.example' })
    );

    expect(res.statusCode).toBe(400);
  });
});
