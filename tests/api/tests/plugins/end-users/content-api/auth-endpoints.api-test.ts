/**
 * The HTTP contract of the plugin's own endpoints, native Better Auth endpoints under `/api/auth`:
 * sign-up and sign-in, cookie and Bearer sessions, password reset, the second factor, the endpoints
 * that are turned off, the indexes, CORS and the origin checks. What the plugin's logic does is in
 * the unit tests (`*.vitest.test.ts` beside the code). This file keeps one case for each thing that
 * only shows against the whole stack: the real Better Auth engine, the database and the Koa
 * middleware chain. The rest of the plugin's endpoints are in the other `auth-*` files of this
 * folder, and the Content API strategy and the permission rules on content in `permissions-*`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { TEST_ORIGIN, TEST_PASSWORD as PASSWORD, USER_UID } from '../utils/constants';
import {
  endpointKit,
  FROM_FRONT_END,
  NEW_PASSWORD,
  RACE_PASSWORDS,
  SECOND_ATTEMPT_PASSWORD,
  serverNodeEnv,
  setupEndpointsApp,
  tableShapes,
  UNTRUSTED,
} from '../utils/content-api-auth';
import { cookieOf } from '../utils/content-api-request';
import { clearSentEmails, emailsAfter } from '../utils/setup-end-users-app';
import { settledTotpFromUri, totpFromUri } from '../utils/totp';

const SESSION_UID = 'plugin::end-users.session';
const VERIFICATION_UID = 'plugin::end-users.verification';
const TWO_FACTOR_UID = 'plugin::end-users.two-factor';

let ctx: TestApp;

const { rq, data, count, signUp, signIn, signedUp } = endpointKit(() => ctx.server);

describe('end-users: the plugin endpoints, over the whole stack', () => {
  beforeAll(async () => {
    ctx = await setupEndpointsApp('auth-endpoints');
  });

  afterAll(stopAllServers);

  describe('the native Better Auth endpoints', () => {
    it('signs a user up and in as one Strapi document per email, however the email is spelled', async () => {
      const up = await signUp('Alice@Example.com ', { name: 'Alice' });

      expect(up.statusCode).toBe(200);
      expect(up.body.user.email).toBe('alice@example.com');
      expect(up.body.user.id).toMatch(/^[a-z0-9]{24,}$/); // a documentId, not a number

      const stored = await data
        .documents(USER_UID)
        .findFirst({ filters: { email: 'alice@example.com' } });

      expect(stored).toMatchObject({
        documentId: up.body.user.id,
        email: 'alice@example.com',
        name: 'Alice',
      });

      const inRes = await signIn('alice@example.com');

      expect(inRes.statusCode).toBe(200);
      expect(inRes.body.token).toEqual(expect.any(String));

      // A wrong password and an unknown email are answered the same way
      const wrongPassword = await signIn('alice@example.com', 'not-the-password');
      const unknown = await signIn('nobody@example.com');

      expect(wrongPassword.statusCode).toBe(401);
      expect(unknown.statusCode).toBe(401);
      expect(unknown.body).toEqual(wrongPassword.body);

      // A second sign-up in another spelling, and two at once, make no second user
      const again = await signUp(' ALICE@example.com');

      expect(again.statusCode).toBeGreaterThanOrEqual(400);

      await Promise.allSettled([signUp('race@example.com'), signUp('race@example.com')]);

      expect(await count(USER_UID, { email: 'alice@example.com' })).toBe(1);
      expect(await count(USER_UID, { email: 'race@example.com' })).toBe(1);
    });

    it('keeps a cookie session from sign-in to sign-out, and lists the sessions by documentId', async () => {
      const { email } = await signedUp();

      const inRes = await signIn(email);
      const cookie = cookieOf(inRes, 'strapi.session_token');

      expect(cookie).toBeDefined();
      expect(inRes.headers['set-cookie'].join(';')).toMatch(/HttpOnly/i);
      // The cookie cache is off by default: nothing answers for a session that was revoked
      expect(cookieOf(inRes, 'strapi.session_data')).toBeUndefined();

      const session = await rq.get('/api/auth/get-session', { headers: { cookie } });

      expect(session.statusCode).toBe(200);
      expect(session.body.user.email).toBe(email);
      expect(session.body.session.userId).toBe(session.body.user.id);

      const list = await rq.get('/api/auth/list-sessions', { headers: { cookie } });

      expect(list.statusCode).toBe(200);
      expect(list.body.length).toBeGreaterThanOrEqual(1);
      expect(list.body[0].userId).toMatch(/^[a-z0-9]{24,}$/);
      // A session's token is its credential: the list never gives it out
      for (const listed of list.body) {
        expect(listed).not.toHaveProperty('token');
      }

      const out = await rq.post('/api/auth/sign-out', {
        body: {},
        headers: { cookie, ...FROM_FRONT_END },
      });

      expect(out.statusCode).toBe(200);

      const after = await rq.get('/api/auth/get-session', { headers: { cookie } });

      expect(after.statusCode).toBe(200);
      expect(after.body).toBeNull();
    });

    it('keeps a Bearer session from sign-in to sign-out', async () => {
      const { email } = await signedUp();

      const token = (await signIn(email)).headers['set-auth-token'];

      expect(token).toEqual(expect.any(String));

      const authorization = `Bearer ${token}`;
      const session = await rq.get('/api/auth/get-session', { headers: { authorization } });

      expect(session.statusCode).toBe(200);
      expect(session.body.user.email).toBe(email);
      expect(
        (await rq.post('/api/auth/sign-out', { body: {}, headers: { authorization } })).statusCode
      ).toBe(200);
      expect(
        (await rq.get('/api/auth/get-session', { headers: { authorization } })).body
      ).toBeNull();
    });

    it('redeems a password reset token once: a second or a simultaneous use fails, and an expired or unknown token is refused', async () => {
      const { email, documentId } = await signedUp();

      const seedToken = (token: string, expiresAt = new Date(Date.now() + 60 * 60 * 1000)) =>
        data.documents(VERIFICATION_UID).create({
          data: { identifier: `reset-password:${token}`, value: documentId, expiresAt },
        });
      const reset = (token: string, newPassword: string) =>
        rq.post('/api/auth/reset-password', { body: { token, newPassword } });

      await seedToken('token-used-twice');

      const first = await reset('token-used-twice', NEW_PASSWORD);

      expect(first.statusCode).toBe(200);
      expect(first.body).toEqual({ status: true });

      const second = await reset('token-used-twice', SECOND_ATTEMPT_PASSWORD);

      expect(second.statusCode).toBe(400);
      expect(second.body.code).toBe('INVALID_TOKEN');
      expect(await count(VERIFICATION_UID, { identifier: 'reset-password:token-used-twice' })).toBe(
        0
      );
      // The first password took, the second attempt changed nothing
      expect((await signIn(email, NEW_PASSWORD)).statusCode).toBe(200);
      expect((await signIn(email, SECOND_ATTEMPT_PASSWORD)).statusCode).toBe(401);
      expect((await signIn(email, PASSWORD)).statusCode).toBe(401);

      // Two at once: one of them wins
      await seedToken('token-used-at-once');

      const results = await Promise.all([
        reset('token-used-at-once', RACE_PASSWORDS[0]),
        reset('token-used-at-once', RACE_PASSWORDS[1]),
      ]);

      expect(results.map(({ statusCode }) => statusCode).sort()).toEqual([200, 400]);

      // An expired token and one that never existed
      await seedToken('token-expired', new Date(Date.now() - 1000));

      expect((await reset('token-expired', NEW_PASSWORD)).statusCode).toBe(400);
      expect((await reset('token-unknown', NEW_PASSWORD)).statusCode).toBe(400);
    });

    it('refuses a banned user`s reset before the password changes, and mails a banned user no reset link', async () => {
      const { email, documentId } = await signedUp();

      await data.documents(VERIFICATION_UID).create({
        data: {
          identifier: 'reset-password:token-of-banned',
          value: documentId,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      await data
        .documents(USER_UID)
        .update({ documentId, data: { banned: true, banReason: 'spam' } });

      const refused = await rq.post('/api/auth/reset-password', {
        body: { token: 'token-of-banned', newPassword: NEW_PASSWORD },
      });

      // What the native sign-in answers a banned user
      expect(refused.statusCode).toBe(403);
      expect(refused.body.code).toBe('BANNED_USER');
      // Refused before anything was spent or changed
      expect(await count(VERIFICATION_UID, { identifier: 'reset-password:token-of-banned' })).toBe(
        1
      );

      await clearSentEmails(ctx.server);

      const requested = await rq.post('/api/auth/request-password-reset', {
        body: { email, redirectTo: `${TEST_ORIGIN}/reset` },
        headers: FROM_FRONT_END,
      });
      const unknown = await rq.post('/api/auth/request-password-reset', {
        body: { email: 'nobody-banned@example.com', redirectTo: `${TEST_ORIGIN}/reset` },
        headers: FROM_FRONT_END,
      });

      // Answered as for an address with no account
      expect(requested.statusCode).toBe(200);
      expect(requested.body).toEqual(unknown.body);

      await data.documents(USER_UID).update({ documentId, data: { banned: false } });

      expect((await signIn(email, PASSWORD)).statusCode).toBe(200);
      expect((await signIn(email, NEW_PASSWORD)).statusCode).toBe(401);

      // A later reset, once the ban is lifted, is mailed, and is the only mail
      const later = await rq.post('/api/auth/request-password-reset', {
        body: { email, redirectTo: `${TEST_ORIGIN}/reset` },
        headers: FROM_FRONT_END,
      });

      expect(later.statusCode).toBe(200);
      expect((await emailsAfter(ctx.server, 1)).map((sent) => sent.to)).toEqual([email]);
    });

    it('asks for the second factor, counts failed codes and forgives them after a good one', async () => {
      const { email, documentId } = await signedUp();
      const cookie = cookieOf(await signIn(email), 'strapi.session_token');
      const enabled = await rq.post('/api/auth/two-factor/enable', {
        body: { password: PASSWORD },
        headers: { cookie, ...FROM_FRONT_END },
      });

      expect(enabled.statusCode).toBe(200);

      // Confirmed with the code of the period before, as an authenticator a little behind shows it:
      // a code is taken once, and the sign-in below uses the current one
      const verified = await rq.post('/api/auth/two-factor/verify-totp', {
        body: { code: await settledTotpFromUri(enabled.body.totpURI, -1) },
        headers: { cookie, ...FROM_FRONT_END },
      });

      expect(verified.statusCode).toBe(200);

      // From now on a password is not enough: Better Auth answers with a challenge and no session
      const challenge = await signIn(email);

      expect(challenge.statusCode).toBe(200);
      expect(challenge.body).toEqual({
        twoFactorRedirect: true,
        // The code by email is offered besides the authenticator app: the plugin sends it through
        // the `two-factor-otp` template
        twoFactorMethods: ['totp', 'otp'],
      });
      // Bearer must not hand out the token of the session two-factor has just deleted
      expect(challenge.headers['set-auth-token']).toBeUndefined();
      expect(cookieOf(challenge, 'strapi.session_token')?.split('=')[1] ?? '').toBe('');

      const twoFactorCookie = cookieOf(challenge, 'strapi.two_factor');

      expect(twoFactorCookie).toBeDefined();

      const countOf = async () =>
        (await data.db.query(TWO_FACTOR_UID).findOne({ where: { userId: documentId } }))
          .failedVerificationCount;

      // Each wrong code is counted by the adapter's incrementOne, on the row, in the database
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const wrong = await rq.post('/api/auth/two-factor/verify-totp', {
          body: { code: '000000' },
          headers: { cookie: twoFactorCookie, ...FROM_FRONT_END },
        });

        expect(wrong.statusCode).toBe(401);
        expect(wrong.body.code).toBe('INVALID_CODE');

        expect(await countOf()).toBe(attempt);
      }

      const right = await rq.post('/api/auth/two-factor/verify-totp', {
        body: { code: totpFromUri(enabled.body.totpURI) },
        headers: { cookie: twoFactorCookie, ...FROM_FRONT_END },
      });

      expect(right.statusCode).toBe(200);
      expect(right.body.user.email).toBe(email);
      expect(right.headers['set-auth-token']).toEqual(expect.any(String));
      expect(await countOf()).toBe(0);
    });

    it('answers 404 to the endpoints of the admin plugin however the path is spelled, and to plugins that are not installed, and serves the rest', async () => {
      const admin: Array<[string, string]> = [
        ['GET', '/api/auth/admin/list-users'],
        ['GET', '/api/auth/admin/list-users/'],
        ['GET', '/api/auth/admin/list-users?limit=1'],
        ['GET', '/api/auth/Admin/list-users'],
        ['GET', '/api/auth/./admin/list-users'],
        ['GET', '/api/auth/x/../admin/list-users'],
        ['GET', '/api/auth/x/%2e%2e/admin/list-users'],
        ['GET', '/api/auth/%61dmin/list-users'],
        ['GET', '/api/auth//admin/list-users'],
        ['POST', '/api/auth/admin/create-user'],
        ['POST', '/api/auth/admin/set-role'],
        ['POST', '/api/auth/admin/ban-user'],
        ['POST', '/api/auth/admin/impersonate-user'],
        ['POST', '/api/auth/admin/remove-user'],
        // The endpoints of Better Auth plugins that are not installed
        ['POST', '/api/auth/sign-in/magic-link'],
        ['GET', '/api/auth/passkey/list-user-passkeys'],
        ['GET', '/api/auth/token'],
        ['GET', '/api/auth/jwks'],
        ['POST', '/api/auth/sign-in/anonymous'],
      ];

      for (const [method, url] of admin) {
        const res =
          method === 'GET'
            ? await rq.get(url)
            : await rq.post(url, { body: { email: 'x@example.com', userId: 'x', role: 'admin' } });

        // The request rides inside the asserted object, so a failure names it
        expect({ method, url, status: res.statusCode }).toEqual({ method, url, status: 404 });
      }

      // username and two-factor are on by default, and the health endpoint answers
      const available = await rq.post('/api/auth/is-username-available', {
        body: { username: 'someone' },
      });

      expect(available.statusCode).toBe(200);
      expect(available.body).toEqual({ available: true });
      expect((await rq.get('/api/auth/ok')).statusCode).toBe(200);

      // The catch-all is not mounted for methods Better Auth does not use
      expect([404, 405]).toContain((await rq.delete('/api/auth/sign-out')).statusCode);
      expect([404, 405]).toContain((await rq.put('/api/auth/sign-out', { body: {} })).statusCode);
    });

    it('creates the hot-path indexes, one user per email, one account per provider and account id, and the rate limit table, in the database', async () => {
      const { sessions, users, accounts, rateLimitCollection, hasRateLimitTable } =
        await tableShapes(ctx.server);

      expect(sessions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ columns: ['token'], type: 'unique' }),
          expect.objectContaining({ columns: ['user_id'] }),
        ])
      );
      expect(users).toEqual(
        expect.arrayContaining([expect.objectContaining({ columns: ['email'], type: 'unique' })])
      );

      // One index over the pair: Postgres's inspector lists its columns in another order than the
      // one they were declared in, and the pair is unique either way
      const pairs = accounts
        .filter((index: { type?: string }) => index.type === 'unique')
        .map((index: { columns: string[] }) => [...index.columns].sort());

      expect(pairs).toContainEqual(['account_id', 'provider_id']);

      // The rate limit is kept in the database, as in production, so its table exists
      expect(rateLimitCollection).toBe('eu_rate_limits');
      expect(hasRateLimitTable).toBe(true);
    });

    it('exposes set-auth-token to a front end on another origin beside what the CORS middleware exposes, allows credentials, sets a cross-site cookie, and lets it send its Authorization header', async () => {
      const { email } = await signedUp();

      const res = await signIn(email, PASSWORD, FROM_FRONT_END);

      expect(res.statusCode).toBe(200);
      expect(res.headers['set-auth-token']).toEqual(expect.any(String));
      expect(res.headers['access-control-allow-origin']).toBe(TEST_ORIGIN);
      expect(res.headers['access-control-allow-credentials']).toBe('true');
      expect(res.headers.vary).toMatch(/Origin/i);

      // Better Auth's Bearer plugin sets Access-Control-Expose-Headers itself, and a plain copy of its
      // value would replace what Strapi's CORS middleware put there
      const exposed = res.headers['access-control-expose-headers']
        .split(',')
        .map((header: string) => header.trim().toLowerCase());

      expect(exposed).toEqual(expect.arrayContaining(['x-request-id', 'set-auth-token']));

      // The session cookie of a front end on another site
      const cookie = ((res.headers['set-cookie'] ?? []) as unknown as string[]).find((value) =>
        value.startsWith('strapi.session_token=')
      );

      expect(cookie).toMatch(/SameSite=None/i);
      expect(cookie).toMatch(/Secure/i);
      expect(cookie).toMatch(/HttpOnly/i);

      // An origin that is not listed gets no CORS headers
      const outside = await signIn(email, PASSWORD, { Origin: UNTRUSTED });

      expect(outside.headers['access-control-allow-origin']).toBeUndefined();

      const preflight = await fetch(`${ctx.server.url}/api/auth/get-session`, {
        method: 'OPTIONS',
        headers: {
          Origin: TEST_ORIGIN,
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'authorization',
        },
      });

      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(TEST_ORIGIN);
      expect(preflight.headers.get('access-control-allow-headers')?.toLowerCase()).toContain(
        'authorization'
      );
    });

    // Better Auth skips its origin and CSRF checks when NODE_ENV is "test" and `advanced.disableOriginCheck`
    // is not set, so under `test` nothing in an API test shows that `trustedOrigins` reaches Better
    // Auth at all. The old suite ran under `test` and had to say so. The app of this file runs
    // `development`, where the checks are on: the test asks the server for its environment, so it
    // still fails if the app is ever started in the one that skips them.
    it('refuses a cookie session from an origin that is not trusted, and changes nothing', async () => {
      expect(await serverNodeEnv(ctx.server)).not.toBe('test');

      const { email, documentId } = await signedUp();
      const cookie = cookieOf(
        await signIn(email, PASSWORD, FROM_FRONT_END),
        'strapi.session_token'
      );
      const post = (path: string, body: unknown, headers: Record<string, string | undefined>) =>
        rq.post(`/api/auth${path}`, { body, headers: { cookie, ...headers } });
      const nameOfUser = async () => (await data.documents(USER_UID).findOne({ documentId })).name;

      for (const headers of [
        { Origin: UNTRUSTED },
        { Referer: `${UNTRUSTED}/page` },
        // no origin or referer at all
        {},
      ]) {
        const res = await post('/update-user', { name: 'Hijacked' }, headers);

        expect({ headers, status: res.statusCode }).toEqual({ headers, status: 403 });

        expect(await nameOfUser()).toBe('Test');
      }

      const foreign = await post('/update-user', { name: 'Hijacked' }, { Origin: UNTRUSTED });

      expect(foreign.body).toMatchObject({ code: 'INVALID_ORIGIN' });

      const before = await count(SESSION_UID);

      expect((await post('/sign-out', {}, { Origin: UNTRUSTED })).statusCode).toBe(403);
      expect(await count(SESSION_UID)).toBe(before);
      expect((await rq.get('/api/auth/get-session', { headers: { cookie } })).body.user.email).toBe(
        email
      );

      // Sign-in too: the right password from the wrong origin gets no cookie
      const signInFromOutside = await signIn(email, PASSWORD, { Origin: UNTRUSTED });

      expect(signInFromOutside.statusCode).toBe(403);
      expect(signInFromOutside.headers['set-cookie']).toBeUndefined();
    });

    it('lets the trusted origin through, and leaves a Bearer request alone: it carries no cookie to forge', async () => {
      const { email, documentId } = await signedUp();
      const inRes = await signIn(email, PASSWORD, FROM_FRONT_END);
      const cookie = cookieOf(inRes, 'strapi.session_token');

      const renamed = await rq.post('/api/auth/update-user', {
        body: { name: 'Renamed' },
        headers: { cookie, ...FROM_FRONT_END },
      });

      expect(renamed.statusCode).toBe(200);
      expect((await data.documents(USER_UID).findOne({ documentId })).name).toBe('Renamed');

      const out = await rq.post('/api/auth/sign-out', {
        body: {},
        headers: { cookie, ...FROM_FRONT_END },
      });

      expect(out.statusCode).toBe(200);
      expect((await rq.get('/api/auth/get-session', { headers: { cookie } })).body).toBeNull();

      // A Bearer request from an untrusted origin
      const authorization = `Bearer ${(await signIn(email, PASSWORD, FROM_FRONT_END)).headers['set-auth-token']}`;
      const bearerOut = await rq.post('/api/auth/sign-out', {
        body: {},
        headers: { authorization, Origin: UNTRUSTED },
      });

      expect(bearerOut.statusCode).toBe(200);
    });

    it('lets the user set preferredLocale through /update-user and refuses lastSignInAt', async () => {
      const { email, documentId } = await signedUp();
      const cookie = cookieOf(
        await signIn(email, PASSWORD, FROM_FRONT_END),
        'strapi.session_token'
      );
      const update = (body: Record<string, unknown>) =>
        rq.post('/api/auth/update-user', { body, headers: { cookie, ...FROM_FRONT_END } });

      // Signing in set the date
      const signedIn = await data.documents(USER_UID).findOne({ documentId });

      expect(signedIn.lastSignInAt).toBeTruthy();

      expect((await update({ preferredLocale: 'fr' })).statusCode).toBe(200);
      expect((await data.documents(USER_UID).findOne({ documentId })).preferredLocale).toBe('fr');

      const refused = await update({ lastSignInAt: '2000-01-01T00:00:00.000Z' });

      expect(refused.statusCode).toBe(400);
      expect(
        new Date((await data.documents(USER_UID).findOne({ documentId })).lastSignInAt).getTime()
      ).toBe(new Date(signedIn.lastSignInAt).getTime());
    });
  });
});
