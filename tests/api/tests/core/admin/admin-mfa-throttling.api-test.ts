import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, scaffoldConfig, stopAllServers } from '@strapi/tests-shared';

import { request, type TestApp } from '../../helpers';
import {
  createRequest,
  createSuperAdminRequest,
  createUser,
  MFA_MODEL,
  readUserState,
  requestStepUp,
  resetSharedMfaState,
  role,
  setupMfaApp,
  totpFor,
  waitForNextTotpStep,
  withStepUp,
} from './utils/mfa';

/**
 * Low enough that a test reaches it in a handful of requests, high enough that the few password
 * logins each account makes on `/login` -- which shares the config -- never meet it, so a 429
 * from the account throttle below cannot be mistaken for the limiter's.
 */
const LIMIT = 5;

/**
 * Rate limiting and throttling over real HTTP. Every other MFA suite runs with the limiter off,
 * and the route ceilings were only ever asserted as config, so nothing proved a request is
 * actually refused, that the per-challenge and per-account caps hold, or that the limiter's key is
 * the account rather than the address.
 */
describe('Admin MFA: throttling over HTTP', () => {
  let ctx: TestApp;
  /** Anonymous requests: `createRequest({ strapi })` of the old suite. */
  const http = () => createRequest(ctx.server);

  let superAdminId: number;
  const password = 'Password123';
  const accounts: Record<
    string,
    { user: { id: number; email: string }; recoveryCodes: string[]; secret: string }
  > = {};

  const login = (email: string) => http().post('/admin/login', { body: { email, password } });

  const completeChallenge = (challengeToken: string, code: string) =>
    http().post('/admin/login/mfa', { body: { challengeToken, code } });

  /** Creates an account and enrols it, keeping its recovery codes. */
  const enrolled = async (key: string) => {
    const user = await createUser(ctx.server, `mfa-throttle-${key}@strapi.io`, password, [
      'mfa-throttle-editor',
    ]);
    const first = await login(user.email);
    const headers = { Authorization: `Bearer ${first.body.data.token}` };
    const enrol = await http().post('/admin/mfa/enrol', {
      headers: await withStepUp(ctx.server, headers, 'mfa.enrol', { method: 'password', password }),
    });
    const verify = await http().post('/admin/mfa/enrol/verify', {
      body: { code: totpFor(enrol.body.data.secret) },
      headers,
    });
    accounts[key] = {
      user,
      recoveryCodes: verify.body.data.recoveryCodes,
      secret: enrol.body.data.secret,
    };
    return accounts[key];
  };

  const bearerFor = async (key: string) => {
    const account = accounts[key];
    const challenge = await login(account.user.email);
    const done = await completeChallenge(
      challenge.body.data.challengeToken,
      account.recoveryCodes.shift()!
    );
    return { Authorization: `Bearer ${done.body.data.token}` };
  };

  beforeAll(async () => {
    ctx = await setupMfaApp({
      name: 'admin-mfa-throttling',
      // The limit and window, read on each request. The test plugin turns the limiter off at
      // boot, like the old app template; it is turned back on below.
      scaffold: (app) =>
        scaffoldConfig(app, 'admin', { rateLimit: { max: LIMIT, interval: { min: 5 } } }),
      seed: { adminRoles: [role('mfa-throttle-editor')] },
    });
    const limiter = await request(ctx.server, '/api/tests/rate-limit', {
      method: 'POST',
      body: { enabled: true },
    });
    expect(limiter.status).toBe(200);

    const rq = await createSuperAdminRequest(ctx.server);

    const me = await rq({ url: '/admin/users/me', method: 'GET' });
    superAdminId = me.body.data.id;
    await resetSharedMfaState(ctx.server, { userIds: [superAdminId] });

    await enrolled('alpha');
    await enrolled('beta');
    await enrolled('gamma');
    await enrolled('delta');
    await enrolled('epsilon');
  });

  /** The account's `admin::mfa-event` rows, of `type` when given. */
  const countEvents = (userId: number, type?: string) =>
    queryDb<number>(ctx.server, MFA_MODEL.event, 'count', {
      where: type ? { userId, type } : { userId },
    });

  /** The account's attempt counter on its `admin::mfa-user-state` row. */
  const failedAttempts = async (userId: number) =>
    Number((await readUserState(ctx.server, userId))?.failedAttempts ?? 0);

  afterAll(stopAllServers);

  /**
   * The attempt counter is a column on the account's state row. A reservation that ends in a
   * success is given back, so a successful login writes nothing an account holder could see.
   */
  test('a successful login writes no event row and leaves no attempt counted', async () => {
    const account = accounts.epsilon;
    const before = await countEvents(account.user.id);

    // Enrolment spent the current step
    await waitForNextTotpStep();
    const challenge = await login(account.user.email);
    const done = await completeChallenge(
      challenge.body.data.challengeToken,
      totpFor(account.secret)
    );

    expect(done.statusCode).toBe(200);
    expect(await countEvents(account.user.id)).toBe(before);
    expect(await failedAttempts(account.user.id)).toBe(0);
  });

  test('a wrong login code counts one attempt and writes one challenge_failed notice', async () => {
    const account = accounts.epsilon;
    const before = await countEvents(account.user.id, 'challenge_failed');
    const counted = await failedAttempts(account.user.id);

    const challenge = await login(account.user.email);
    const wrong = await completeChallenge(challenge.body.data.challengeToken, '000000');

    expect(wrong.statusCode).toBe(400);
    expect(await countEvents(account.user.id, 'challenge_failed')).toBe(before + 1);
    expect(await failedAttempts(account.user.id)).toBe(counted + 1);
  });

  /** A typo while scanning the QR code is not a security event, but it still costs an attempt. */
  test('a wrong setup code counts one attempt and writes no event row', async () => {
    const user = await createUser(ctx.server, 'mfa-throttle-setup@strapi.io', password, [
      'mfa-throttle-editor',
    ]);
    const first = await login(user.email);
    const headers = { Authorization: `Bearer ${first.body.data.token}` };
    const enrol = await http().post('/admin/mfa/enrol', {
      headers: await withStepUp(ctx.server, headers, 'mfa.enrol', { method: 'password', password }),
    });
    expect(enrol.statusCode).toBe(200);
    const before = await countEvents(user.id);

    const wrong = await http().post('/admin/mfa/enrol/verify', {
      body: { code: '000000' },
      headers,
    });

    expect(wrong.statusCode).toBe(400);
    expect(await failedAttempts(user.id)).toBe(1);
    expect(await countEvents(user.id)).toBe(before);
  });

  test('a credential route refuses the attempt past the limit with 429', async () => {
    const headers = await bearerFor('alpha');
    // The step-up checks every secret now. A password step-up of an enrolled account is refused
    // without charging the account's attempts, so only the route limiter can answer 429 here.
    const stepUp = () =>
      requestStepUp(ctx.server, headers, 'mfa.disable', {
        method: 'password',
        password: 'wrong-password',
      });

    // The password step-up that enrolled the account spent one of its allowance on this route
    const statuses: number[] = [];
    for (let i = 1; i <= LIMIT; i += 1) {
      statuses.push((await stepUp()).statusCode);
    }

    expect(statuses).toHaveLength(LIMIT);
    expect(statuses.slice(0, LIMIT - 1).every((status) => status === 400)).toBe(true);
    expect(statuses[LIMIT - 1]).toBe(429);
  });

  /**
   * With a session, the limiter keys on the account and the route. Keyed on the address -- as it
   * was -- every administrator behind one office NAT shared a bucket and locked each other out.
   */
  test('another account behind the same address still has its own allowance', async () => {
    const headers = await bearerFor('beta');

    const res = await requestStepUp(ctx.server, headers, 'mfa.disable', {
      method: 'password',
      password: 'wrong-password',
    });

    expect(res.statusCode).toBe(400);
  });

  test('a challenge is destroyed after its attempt cap, so a correct code no longer works', async () => {
    const account = accounts.gamma;
    const challenge = await login(account.user.email);
    const { challengeToken } = challenge.body.data;

    for (let i = 0; i < 5; i += 1) {
      const wrong = await completeChallenge(challengeToken, '000000');
      expect(wrong.statusCode).toBe(400);
    }

    const right = await completeChallenge(challengeToken, account.recoveryCodes.shift()!);
    expect(right.statusCode).toBe(400);
  });

  /**
   * Without an account-wide cap the per-challenge one is a speed bump: a fresh challenge resets
   * it. Ten failures across challenges throttle the account itself.
   */
  test('failures across fresh challenges throttle the account itself', async () => {
    const account = accounts.delta;

    for (let round = 0; round < 2; round += 1) {
      const challenge = await login(account.user.email);
      for (let i = 0; i < 5; i += 1) {
        await completeChallenge(challenge.body.data.challengeToken, '000000');
      }
    }

    const throttled = await login(account.user.email);
    expect(throttled.statusCode).toBe(429);
  });
});
