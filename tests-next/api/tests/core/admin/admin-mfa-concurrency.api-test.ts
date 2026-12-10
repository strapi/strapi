import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../helpers';
import {
  createRequest,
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
      body: { password },
      headers,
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
});
