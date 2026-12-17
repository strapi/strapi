import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../helpers';
import {
  bearerFor,
  createRequest,
  MFA_MODEL,
  setServerConfig,
  createSuperAdminRequest,
  createUser,
  readUserState,
  resetSharedMfaState,
  role,
  setSecuritySettings,
  setupMfaApp,
  totpFor,
  user as seededUser,
  waitForNextTotpStep,
  withStepUp,
} from './utils/mfa';

const okCount = (responses: Array<{ statusCode: number }>) =>
  responses.filter((res) => res.statusCode === 200).length;

/**
 * Every single-use guarantee in the feature -- a challenge, a recovery code, a TOTP step, a pending
 * enrolment -- is a conditional UPDATE or DELETE whose affected-row count decides who wins. The
 * unit tests prove the service issues those statements against a hand-written in-memory store;
 * this proves the statements hold against a real database, under requests that actually race.
 *
 * SQLite serializes queries, not requests, so a pass on SQLite says nothing about Postgres or
 * MySQL -- where MySQL reports changed rather than matched rows: the CI legs of those databases
 * run this file against them.
 */
describe('Admin MFA: single use under concurrent requests', { timeout: 180_000 }, () => {
  let ctx: TestApp;
  /** Anonymous requests: `createRequest({ strapi })` of the old suite. */
  const http = () => createRequest(ctx.server);

  let user: { id: number; email: string };
  let secret: string;
  let recoveryCodes: string[] = [];
  let superAdminId: number;
  const password = 'Password123';

  const login = () => http().post('/admin/login', { body: { email: user.email, password } });

  const completeChallenge = (challengeToken: string, code: string) =>
    http().post('/admin/login/mfa', { body: { challengeToken, code } });

  beforeAll(async () => {
    ctx = await setupMfaApp({
      name: 'admin-mfa-concurrency',
      seed: {
        adminRoles: [role('mfa-concurrency-editor')],
        adminUsers: [
          seededUser('mfa-concurrency-editor@strapi.io', password, ['mfa-concurrency-editor']),
        ],
      },
    });
    const rq = await createSuperAdminRequest(ctx.server);

    const me = await rq({ url: '/admin/users/me', method: 'GET' });
    superAdminId = me.body.data.id;
    await resetSharedMfaState(ctx.server, { userIds: [superAdminId] });

    [, user] = ctx.seeded.adminUsers;
  });

  afterAll(stopAllServers);

  test('two verifications of one pending enrolment: exactly one completes it', async () => {
    const first = await login();
    const headers = { Authorization: `Bearer ${first.body.data.token}` };
    const enrol = await http().post('/admin/mfa/enrol', {
      headers: await withStepUp(ctx.server, headers, 'mfa.enrol', { method: 'password', password }),
    });
    secret = enrol.body.data.secret;
    const code = totpFor(secret);

    const verify = () => http().post('/admin/mfa/enrol/verify', { body: { code }, headers });
    const results = await Promise.all([verify(), verify()]);

    expect(okCount(results)).toBe(1);
    recoveryCodes = results.find((res) => res.statusCode === 200)!.body.data.recoveryCodes;
    expect(recoveryCodes).toHaveLength(10);
  });

  test('two completions of one challenge: exactly one session', async () => {
    const challenge = await login();
    const { challengeToken } = challenge.body.data;
    const [a, b] = [recoveryCodes.shift()!, recoveryCodes.shift()!];

    const results = await Promise.all([
      completeChallenge(challengeToken, a),
      completeChallenge(challengeToken, b),
    ]);

    expect(okCount(results)).toBe(1);
  });

  test('one recovery code on two challenges: it is spent exactly once', async () => {
    const [first, second] = await Promise.all([login(), login()]);
    const code = recoveryCodes.shift()!;

    const results = await Promise.all([
      completeChallenge(first.body.data.challengeToken, code),
      completeChallenge(second.body.data.challengeToken, code),
    ]);

    expect(okCount(results)).toBe(1);
  });

  test('one TOTP code on two challenges: its step is consumed exactly once', async () => {
    await waitForNextTotpStep();
    const [first, second] = await Promise.all([login(), login()]);
    const code = totpFor(secret);

    const results = await Promise.all([
      completeChallenge(first.body.data.challengeToken, code),
      completeChallenge(second.body.data.challengeToken, code),
    ]);

    expect(okCount(results)).toBe(1);
  });

  /**
   * The account tier is one conditional increment on the account's state row, so the requests of a
   * burst cannot all read the same count and each verify. Fired across enough fresh challenges that
   * the per-challenge cap never decides it: at most `maxUserAttempts` codes are checked.
   */
  test('a burst of wrong codes never exceeds the account cap', async () => {
    const maxUserAttempts = 10;
    const maxChallengeAttempts = 5;
    const burst = maxUserAttempts * 3;
    const target = await createUser(ctx.server, 'mfa-concurrency-burst@strapi.io', password, [
      'mfa-concurrency-editor',
    ]);
    try {
      const headers = await bearerFor(ctx.server, target.email);
      const enrol = await http().post('/admin/mfa/enrol', {
        headers: await withStepUp(ctx.server, headers, 'mfa.enrol', {
          method: 'password',
          password,
        }),
      });
      const verify = await http().post('/admin/mfa/enrol/verify', {
        body: { code: totpFor(enrol.body.data.secret) },
        headers,
      });
      expect(verify.statusCode).toBe(200);

      const signIn = () => http().post('/admin/login', { body: { email: target.email, password } });
      const challenges = await Promise.all(
        Array.from({ length: Math.ceil(burst / maxChallengeAttempts) }, signIn)
      );
      const tokens = challenges.map((res) => res.body.data.challengeToken as string);

      const results = await Promise.all(
        Array.from({ length: burst }, (_, i) =>
          completeChallenge(tokens[i % tokens.length], '000000')
        )
      );

      // A checked wrong code answers 400; a throttled one 429
      const checked = results.filter((res) => res.statusCode === 400).length;
      expect(checked).toBeLessThanOrEqual(maxUserAttempts);
      expect(results.filter((res) => res.statusCode === 429).length).toBeGreaterThan(0);

      const state = await readUserState(ctx.server, target.id);
      expect(Number(state.failedAttempts)).toBeLessThanOrEqual(maxUserAttempts);
      expect(
        await queryDb(ctx.server, MFA_MODEL.event, 'count', {
          where: { userId: target.id, type: 'challenge_failed' },
        })
      ).toBeLessThanOrEqual(maxUserAttempts);
    } finally {
      await resetSharedMfaState(ctx.server, { userIds: [superAdminId, target.id] });
    }
  });

  /**
   * A required user's first sessions stamp the grace deadline. Two at once must agree on one
   * deadline rather than each stamping its own, or the later one silently extends the grace.
   */
  test('two first logins for a newly required account stamp one grace deadline', async () => {
    const other = await createUser(ctx.server, 'mfa-concurrency-required@strapi.io', password, [
      'mfa-concurrency-editor',
    ]);
    try {
      await setSecuritySettings(ctx.server, {
        mfa: { mode: 'required', graceDays: 7 },
        trustedDevices: { enabled: true, days: 30 },
        passkeys: { enabled: true },
      });

      const signIn = () => http().post('/admin/login', { body: { email: other.email, password } });
      const results = await Promise.all([signIn(), signIn()]);

      expect(okCount(results)).toBe(2);
      const stamps = results.map((res) => res.body.data.mfaGraceUntil);
      expect(stamps[0]).toEqual(expect.any(String));
      expect(stamps[1]).toBe(stamps[0]);

      const state = await readUserState(ctx.server, other.id);
      expect(new Date(state.graceUntil).toISOString()).toBe(stamps[0]);
    } finally {
      await resetSharedMfaState(ctx.server, { userIds: [superAdminId] });
    }
  });

  /**
   * Removing the authenticator app and the only passkey at once: each request reads the other
   * factor as still there before either deletes. The service decides again after its delete,
   * inside a transaction that first locks the account's state row, so a required account keeps at
   * least one factor.
   */
  test('two concurrent factor removals never leave a required account with no factor', async () => {
    const owner = await createUser(ctx.server, 'mfa-concurrency-factors@strapi.io', password, [
      'mfa-concurrency-editor',
    ]);
    try {
      // A relying party, so the passkey counts as usable and the app may be removed beside it
      await setServerConfig(ctx.server, 'admin.auth.mfa.webauthn', {
        rpId: 'localhost',
        origins: ['http://localhost:1337'],
      });
      const headers = await bearerFor(ctx.server, owner.email);
      const post = (
        url: string,
        body: Record<string, unknown>,
        withHeaders: Record<string, string> = headers
      ) => http()({ url: `/admin${url}`, method: 'POST', body, headers: withHeaders });
      const enrol = await post(
        '/mfa/enrol',
        {},
        await withStepUp(ctx.server, headers, 'mfa.enrol', { method: 'password', password })
      );
      const ownerSecret = enrol.body.data.secret;
      const verify = await post('/mfa/enrol/verify', { code: totpFor(ownerSecret) });
      const [recovery] = verify.body.data.recoveryCodes;
      const passkey = await queryDb<any>(ctx.server, MFA_MODEL.factor, 'create', {
        data: {
          userId: owner.id,
          type: 'passkey',
          status: 'active',
          credentialId: 'concurrency-factors-credential',
          publicKey: 'AQIDBA',
          counter: 0,
          name: 'Key',
          activatedAt: new Date(),
        },
      });
      await setSecuritySettings(ctx.server, {
        mfa: { mode: 'required', graceDays: 7 },
        trustedDevices: { enabled: true, days: 30 },
        passkeys: { enabled: true },
      });
      await waitForNextTotpStep();
      // Both step-ups first, one per action, so the two removals race each other and nothing else
      const removeTotp = await withStepUp(
        ctx.server,
        headers,
        'mfa.totp.remove',
        totpFor(ownerSecret)
      );
      const removePasskey = await withStepUp(ctx.server, headers, 'mfa.passkeys.remove', recovery);

      const results = await Promise.all([
        post('/mfa/totp/remove', {}, removeTotp),
        post('/mfa/passkeys/remove', { id: String(passkey.id) }, removePasskey),
      ]);

      // At most one removal lands, and the loser is the required refusal
      expect(results.filter((res) => res.statusCode === 204).length).toBeLessThanOrEqual(1);
      for (const res of results.filter((r) => r.statusCode !== 204)) {
        expect(res.body.error.details.code).toBe('MFA_REQUIRED');
      }
      expect(
        await queryDb(ctx.server, MFA_MODEL.factor, 'count', {
          where: { userId: owner.id, status: 'active' },
        })
      ).toBeGreaterThanOrEqual(1);
    } finally {
      await setServerConfig(ctx.server, 'admin.auth.mfa.webauthn', undefined);
      await resetSharedMfaState(ctx.server, { userIds: [superAdminId, owner.id] });
    }
  });
});
