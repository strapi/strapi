/**
 * Rate limiting, the lockout after failed sign-ins and the password policy, over the whole stack.
 * Each of the three groups has an app of its own: the rate limit is on in the first, and off in
 * the second, where many sign-ins from one address in a row are what is under test. The lockout
 * with the rate limit kept in the database is in `auth-lockout-database`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { bearer, TEST_ORIGIN, TEST_PASSWORD as PASSWORD } from '../utils/constants';
import { FROM_FRONT_END, NEW_PASSWORD } from '../utils/content-api-auth';
import { cookieOf, createRq } from '../utils/content-api-request';
import { setupEndUsersApp } from '../utils/setup-end-users-app';

let ctx: TestApp;

const rq = createRq(() => ctx.server);

describe('end-users: rate limiting', () => {
  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'auth-rate-limit',
      // The sign-ins come from the front end: without its origin Better Auth answers 403 before the
      // limit is counted against a real attempt
      pluginConfig: {
        rateLimit: { enabled: true, window: 60, max: 3 },
        trustedOrigins: [TEST_ORIGIN],
      },
    });
  });

  afterAll(stopAllServers);

  it('answers 429 to the fourth sign-in within the window', async () => {
    const signIn = () =>
      rq.post('/api/auth/sign-in/email', {
        body: { email: 'limited@example.com', password: PASSWORD },
        headers: FROM_FRONT_END,
      });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await signIn()).statusCode).not.toBe(429);
    }

    expect((await signIn()).statusCode).toBe(429);
  });

  it('answers 404 to the password check, signed in or not: nothing here calls it, and it has no lockout', async () => {
    const up = await rq.post('/api/auth/sign-up/email', {
      body: { email: 'limited-check@example.com', password: PASSWORD, name: 'Limited' },
      headers: FROM_FRONT_END,
    });

    expect(up.statusCode).toBe(200);

    const check = (headers: Record<string, string> = {}) =>
      rq.post('/api/auth/verify-password', { body: { password: PASSWORD }, headers });

    expect((await check(bearer(up.headers['set-auth-token']))).statusCode).toBe(404);
    expect((await check()).statusCode).toBe(404);
  });
});

describe('end-users: lockout after failed sign-ins and the password policy', () => {
  beforeAll(async () => {
    // Many sign-ins from one address in a row: the rate limiter is not what is under test. The
    // front end of the sign-ups is a trusted origin. The app is new, so no lockout counter of an
    // earlier run is there to be cleared
    ctx = await setupEndUsersApp({
      name: 'auth-lockout',
      pluginConfig: { rateLimit: { enabled: false }, trustedOrigins: [TEST_ORIGIN] },
    });
  });

  afterAll(stopAllServers);

  it('signs in by username, answers a wrong password as always, and locks on the sixth failure', async () => {
    const email = 'locked@example.com';
    const signedUp = await rq.post('/api/auth/sign-up/email', {
      body: { email, password: PASSWORD, name: 'Locked', username: 'locked_user' },
      headers: FROM_FRONT_END,
    });

    expect(signedUp.statusCode).toBe(200);

    const byUsername = (password: string) =>
      rq.post('/api/auth/sign-in/username', {
        body: { username: 'locked_user', password },
        headers: FROM_FRONT_END,
      });
    const byEmail = (password: string) =>
      rq.post('/api/auth/sign-in/email', { body: { email, password }, headers: FROM_FRONT_END });

    expect((await byUsername(PASSWORD)).statusCode).toBe(200);

    const wrong = await byEmail('not-the-password');

    expect(wrong.statusCode).toBe(401);
    expect(wrong.body.code).toBe('INVALID_EMAIL_OR_PASSWORD');

    // Four more failures make five; the lock is in force from the next request on
    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect((await byEmail('not-the-password')).statusCode).toBe(401);
    }

    const locked = await byEmail('not-the-password');

    expect(locked.statusCode).toBe(403);
    expect(locked.body).toEqual({
      code: 'ACCOUNT_LOCKED',
      message: 'This account is locked. Try again later.',
    });

    // Not even the right password, and by either way in; the answer never says when it ends
    const right = await byEmail(PASSWORD);
    const rightByUsername = await byUsername(PASSWORD);

    expect(right.statusCode).toBe(403);
    expect(right.body).toEqual(locked.body);
    expect(rightByUsername.statusCode).toBe(403);
    expect(rightByUsername.body).toEqual(locked.body);
  });

  it('locks an address nobody has after the same number of failures, with the same answer', async () => {
    const stranger = (password: string) =>
      rq.post('/api/auth/sign-in/email', {
        body: { email: 'nobody@example.com', password },
        headers: FROM_FRONT_END,
      });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await stranger('not-the-password')).statusCode).toBe(401);
    }

    const locked = await stranger('not-the-password');

    // The body of a locked account: whether an address has an account is not for the lock to tell
    expect(locked.statusCode).toBe(403);
    expect(locked.body).toEqual({
      code: 'ACCOUNT_LOCKED',
      message: 'This account is locked. Try again later.',
    });
  });

  it('changes the password and signs the other session out, and refuses a weak new one with PASSWORD_TOO_WEAK', async () => {
    const email = 'policy@example.com';
    const signedUp = await rq.post('/api/auth/sign-up/email', {
      body: { email, password: PASSWORD, name: 'Policy' },
      headers: FROM_FRONT_END,
    });

    expect(signedUp.statusCode).toBe(200);

    const cookie = cookieOf(signedUp, 'strapi.session_token');
    const other = cookieOf(
      await rq.post('/api/auth/sign-in/email', {
        body: { email, password: PASSWORD },
        headers: FROM_FRONT_END,
      }),
      'strapi.session_token'
    );
    const change = (newPassword: string) =>
      rq.post('/api/auth/change-password', {
        body: { currentPassword: PASSWORD, newPassword, revokeOtherSessions: true },
        headers: { ...FROM_FRONT_END, Cookie: cookie },
      });

    const weak = await change('short');

    expect(weak.statusCode).toBe(400);
    expect(weak.body.code).toBe('PASSWORD_TOO_WEAK');

    // A refused change leaves the other session alone
    expect(
      (await rq.get('/api/auth/get-session', { headers: { cookie: other } })).body
    ).not.toBeNull();

    const changed = await change(NEW_PASSWORD);

    expect(changed.statusCode).toBe(200);

    // Better Auth ends every session, the caller's included, and gives the caller a new one
    const renewed = cookieOf(changed, 'strapi.session_token');

    expect(renewed).toBeTruthy();
    expect((await rq.get('/api/auth/get-session', { headers: { cookie: other } })).body).toBeNull();
    expect((await rq.get('/api/auth/get-session', { headers: { cookie } })).body).toBeNull();
    expect(
      (await rq.get('/api/auth/get-session', { headers: { cookie: renewed } })).body
    ).not.toBeNull();
  });
});
