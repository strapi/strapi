/**
 * A user who turned two-factor on is asked for it at every sign-in without a second factor of its
 * own, not only at the password one: a magic link and an emailed code answer with the challenge
 * and no session, whether or not a role requires two-factor. The code of the authenticator then
 * finishes the sign-in, and the session that makes is the one a role that requires two-factor
 * accepts. Both plugins are the project's to opt into, so the app installs them from its plugin
 * config (`server/second-factor-challenge-plugins.js`).
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { TEST_PASSWORD as PASSWORD, USER_UID } from '../utils/constants';
import { endpointKit, FROM_FRONT_END, setupEndpointsApp } from '../utils/content-api-auth';
import { cookieOf } from '../utils/content-api-request';
import { setSettings } from '../utils/end-users-fixtures';
import { settledTotpFromUri } from '../utils/totp';

const SCRIPT = 'second-factor-challenge-plugins';
const SESSION_UID = 'plugin::end-users.session';

let ctx: TestApp;

const { rq, data, count, signedUp } = endpointKit(() => ctx.server);

const post = (route: string, body: unknown, cookie = '') =>
  rq.post(`/api/auth${route}`, { body, headers: { cookie, ...FROM_FRONT_END } });

describe('end-users: the second factor at sign-ins other than the password', () => {
  beforeAll(async () => {
    ctx = await setupEndpointsApp('second-factor-challenge', {
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, `server/${SCRIPT}.js`));
      },
    });
    await setSettings(ctx.server, { methods: { magicLink: true, emailOtp: true } });
  });

  afterAll(stopAllServers);

  /** A user whose authenticator is confirmed, with the URI it was set up from */
  const withTwoFactor = async ({ verified = false } = {}) => {
    const user = await signedUp();

    // Better Auth ends every other session of a user whose address is not confirmed when they sign
    // in by a link, and removes their password account: only a confirmed user keeps either
    if (verified) {
      await data.db
        .query(USER_UID)
        .update({ where: { email: user.email }, data: { emailVerified: true } });
    }
    const enabled = await post('/two-factor/enable', { password: PASSWORD }, user.cookie);

    expect(enabled.statusCode).toBe(200);

    const uri = enabled.body.totpURI as string;

    expect(
      (
        await post(
          '/two-factor/verify-totp',
          { code: await settledTotpFromUri(uri, -1) },
          user.cookie
        )
      ).statusCode
    ).toBe(200);

    return { ...user, uri };
  };

  const lastLink = async (email: string) => {
    const links = await runInServer<Array<{ email: string; token: string }>>(
      ctx.server,
      SCRIPT,
      'links'
    );

    return links.filter((link) => link.email === email).at(-1)!.token;
  };

  it('answers a magic link of a user with two-factor on with the challenge, and makes no session', async () => {
    const { email, documentId } = await withTwoFactor();

    expect((await post('/sign-in/magic-link', { email })).statusCode).toBe(200);

    const followed = await rq.get(`/api/auth/magic-link/verify?token=${await lastLink(email)}`, {
      headers: FROM_FRONT_END,
    });

    expect(followed.body).toMatchObject({ twoFactorRedirect: true });
    // Nothing that has not passed the second factor is left to sign in with
    expect(await count(SESSION_UID, { userId: documentId, twoFactorVerified: false })).toBe(0);
    expect(followed.headers['set-auth-token']).toBeUndefined();
    expect(cookieOf(followed, 'strapi.two_factor')).toContain('strapi.two_factor=');
  });

  it('keeps the sessions a verified user already has, and still asks for the second factor', async () => {
    const { email, documentId } = await withTwoFactor({ verified: true });
    const before = await count(SESSION_UID, { userId: documentId });

    expect(before).toBeGreaterThan(0);
    expect((await post('/sign-in/magic-link', { email })).statusCode).toBe(200);

    const followed = await rq.get(`/api/auth/magic-link/verify?token=${await lastLink(email)}`, {
      headers: FROM_FRONT_END,
    });

    expect(followed.body).toMatchObject({ twoFactorRedirect: true });
    expect(await count(SESSION_UID, { userId: documentId })).toBe(before);
    expect(await count(SESSION_UID, { userId: documentId, twoFactorVerified: false })).toBe(0);
    expect(followed.headers['set-auth-token']).toBeUndefined();
  });

  it('sends a browser that followed the link on to its callback with twoFactorRedirect=true, and no session', async () => {
    const { email, documentId } = await withTwoFactor({ verified: true });
    const before = await count(SESSION_UID, { userId: documentId });

    expect(
      (await post('/sign-in/magic-link', { email, callbackURL: '/welcome?from=mail' })).statusCode
    ).toBe(200);

    const followed = await rq.get(
      `/api/auth/magic-link/verify?token=${await lastLink(email)}&callbackURL=${encodeURIComponent('/welcome?from=mail')}`,
      { headers: FROM_FRONT_END }
    );
    const location = new URL(followed.headers.location, 'http://localhost');

    expect(followed.statusCode).toBe(302);
    expect(location.pathname).toBe('/welcome');
    expect(location.searchParams.get('from')).toBe('mail');
    expect(location.searchParams.get('twoFactorRedirect')).toBe('true');
    // The challenge cookie goes with the redirect, and no session does
    expect(cookieOf(followed, 'strapi.two_factor')).toContain('strapi.two_factor=');
    expect(followed.headers['set-auth-token']).toBeUndefined();
    expect(await count(SESSION_UID, { userId: documentId })).toBe(before);
  });

  it('finishes the magic-link sign-in with the authenticator code, and the session is a full one', async () => {
    const { email, uri } = await withTwoFactor();

    await post('/sign-in/magic-link', { email });

    const followed = await rq.get(`/api/auth/magic-link/verify?token=${await lastLink(email)}`, {
      headers: FROM_FRONT_END,
    });
    const verified = await post(
      '/two-factor/verify-totp',
      { code: await settledTotpFromUri(uri, 0) },
      cookieOf(followed, 'strapi.two_factor')
    );

    expect(verified.statusCode).toBe(200);
    expect(verified.headers['set-auth-token']).toEqual(expect.any(String));
    expect(
      (
        await rq.get('/api/users/me', {
          headers: { authorization: `Bearer ${verified.headers['set-auth-token']}` },
        })
      ).statusCode
    ).toBe(200);
  });

  it('answers an emailed sign-in code of a user with two-factor on with the challenge, and makes no session', async () => {
    const { email, documentId } = await withTwoFactor();

    expect(
      (await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })).statusCode
    ).toBe(200);

    const codes = await runInServer<Array<{ email: string; otp: string; type: string }>>(
      ctx.server,
      SCRIPT,
      'codes'
    );
    const { otp } = codes.filter((sent) => sent.email === email && sent.type === 'sign-in').at(-1)!;
    const answered = await post('/sign-in/email-otp', { email, otp });

    expect(answered.body).toMatchObject({ twoFactorRedirect: true });
    // Nothing that has not passed the second factor is left to sign in with
    expect(await count(SESSION_UID, { userId: documentId, twoFactorVerified: false })).toBe(0);
    expect(answered.headers['set-auth-token']).toBeUndefined();
  });

  it('signs a user without two-factor straight in with a magic link', async () => {
    const { email } = await signedUp();

    await rq.post('/api/auth/sign-in/magic-link', { body: { email }, headers: FROM_FRONT_END });

    const followed = await rq.get(`/api/auth/magic-link/verify?token=${await lastLink(email)}`, {
      headers: FROM_FRONT_END,
    });

    expect(followed.body).not.toHaveProperty('twoFactorRedirect');
    expect(followed.headers['set-auth-token']).toEqual(expect.any(String));
  });
});
