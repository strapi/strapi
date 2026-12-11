/**
 * The second factor of the native endpoints, past the happy path: the challenge a password
 * sign-in leaves is not a session, a code is taken once (also when two sign-ins send it at the same
 * time, and for a secret imported with the base32 prefix), the period before the current one is
 * taken once and no older one, ten wrong codes lock it, and it is turned off only for the right
 * password. The first sign-in with it is in `auth-endpoints`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { TEST_PASSWORD as PASSWORD, USER_UID } from '../utils/constants';
import {
  encryptBase32Secret,
  endpointKit,
  FROM_FRONT_END,
  setupEndpointsApp,
} from '../utils/content-api-auth';
import { cookieOf } from '../utils/content-api-request';
import { TEST_SECRET } from '../utils/setup-end-users-app';
import { totpFromUri } from '../utils/totp';

const SESSION_UID = 'plugin::end-users.session';
const TWO_FACTOR_UID = 'plugin::end-users.two-factor';

let ctx: TestApp;

const { rq, data, count, signIn, signedUp } = endpointKit(() => ctx.server);

describe('end-users: the plugin endpoints, over the whole stack', () => {
  beforeAll(async () => {
    ctx = await setupEndpointsApp('auth-second-factor');
  });

  afterAll(stopAllServers);

  describe('the second factor, past the happy path', () => {
    const post = (path: string, body: unknown, cookie: string) =>
      rq.post(`/api/auth${path}`, { body, headers: { cookie, ...FROM_FRONT_END } });

    /** A user whose authenticator is confirmed, with the URI it was set up from */
    const withTwoFactor = async () => {
      const user = await signedUp();
      const enabled = await post('/two-factor/enable', { password: PASSWORD }, user.cookie);

      expect(enabled.statusCode).toBe(200);

      const uri = enabled.body.totpURI as string;

      // The previous period's code: a code is taken once, and the tests sign in with the current one
      expect(
        (await post('/two-factor/verify-totp', { code: totpFromUri(uri, -1) }, user.cookie))
          .statusCode
      ).toBe(200);

      return { ...user, uri };
    };

    /** What a password sign-in gives a user with two-factor: the cookie that carries the challenge */
    const challengeOf = async (email: string) => {
      const res = await signIn(email);

      expect(res.body.twoFactorRedirect).toBe(true);

      return cookieOf(res, 'strapi.two_factor');
    };

    const rowOf = (documentId: string) =>
      data.db.query(TWO_FACTOR_UID).findOne({ where: { userId: documentId } });

    it('opens nothing at the password step: the challenge is not a session', async () => {
      const { email, documentId } = await withTwoFactor();
      const before = await count(SESSION_UID, { userId: documentId });
      const challenge = await challengeOf(email);

      // The sign-in made a session and took it back at once: only the sign-up's is left
      expect(await count(SESSION_UID, { userId: documentId })).toBe(before);

      // The challenge cookie is all the client holds: no route takes it for a session
      for (const route of ['/api/users/me', '/api/users/me/profile']) {
        const res = await rq.get(route, { headers: { cookie: challenge } });

        expect({ route, refused: [401, 403].includes(res.statusCode) }).toEqual({
          route,
          refused: true,
        });
      }

      expect(
        (await rq.get('/api/auth/get-session', { headers: { cookie: challenge } })).body
      ).toBeNull();
      expect(
        (await rq.get('/api/auth/list-sessions', { headers: { cookie: challenge } })).statusCode
      ).toBe(401);
    });

    /**
     * The code of a period, worked out after the sign-ins that came before it (they hash a password,
     * so a period could end during them), and out of the last two seconds of a period first, for the
     * offsets that sit at the edge of what is accepted.
     */
    const settledCode = async (uri: string, periodOffset: number) => {
      const left = 30_000 - (Date.now() % 30_000);

      if (left < 2000) {
        await new Promise((resolve) => {
          setTimeout(resolve, left + 50);
        });
      }

      return totpFromUri(uri, periodOffset);
    };

    const verifyWith = async (email: string, uri: string, periodOffset: number) => {
      const challenge = await challengeOf(email);

      return post(
        '/two-factor/verify-totp',
        { code: await settledCode(uri, periodOffset) },
        challenge
      );
    };

    /** As if the authenticator was confirmed long ago: no period of it has been used */
    const forgetUsedPeriod = (documentId: string) =>
      data.db
        .query(TWO_FACTOR_UID)
        .update({ where: { userId: documentId }, data: { lastTotpStep: null } });

    it('takes a code from the period before this one once, and refuses one from two periods back', async () => {
      const { email, documentId, uri } = await withTwoFactor();

      await forgetUsedPeriod(documentId);

      const tooOld = await verifyWith(email, uri, -2);

      expect(tooOld.statusCode).toBe(401);
      expect(tooOld.body.code).toBe('INVALID_CODE');

      // Better Auth allows one period of clock drift either way, and the plugin keeps that, once.
      // One code, worked out once after both challenges, so no period can end between the two tries
      const challenges = [await challengeOf(email), await challengeOf(email)];
      const code = await settledCode(uri, -1);

      expect((await post('/two-factor/verify-totp', { code }, challenges[0])).statusCode).toBe(200);

      const again = await post('/two-factor/verify-totp', { code }, challenges[1]);

      expect(again.statusCode).toBe(401);
      expect(again.body.code).toBe('INVALID_CODE');
    });

    it('takes a code once: the same code is refused on a second sign-in inside its window', async () => {
      const { email, documentId, uri } = await withTwoFactor();
      const challenges = [await challengeOf(email), await challengeOf(email)];
      const sessions = await count(SESSION_UID, { userId: documentId });
      const code = totpFromUri(uri);

      expect((await post('/two-factor/verify-totp', { code }, challenges[0])).statusCode).toBe(200);

      const replayed = await post('/two-factor/verify-totp', { code }, challenges[1]);

      expect(replayed.statusCode).toBe(401);
      expect(replayed.body.code).toBe('INVALID_CODE');
      expect(replayed.headers['set-auth-token']).toBeUndefined();
      expect(await count(SESSION_UID, { userId: documentId })).toBe(sessions + 1);
    });

    it('takes a code once when two sign-ins send it at the same time', async () => {
      const { email, documentId, uri } = await withTwoFactor();
      const challenges = [await challengeOf(email), await challengeOf(email)];
      const sessions = await count(SESSION_UID, { userId: documentId });
      const code = await settledCode(uri, 0);

      const results = await Promise.all(
        challenges.map((challenge) => post('/two-factor/verify-totp', { code }, challenge))
      );

      // The conditional update gives the code to one request; the other is refused as a wrong code
      expect(results.map(({ statusCode }) => statusCode).sort()).toEqual([200, 401]);
      expect(results.find(({ statusCode }) => statusCode === 401)?.body.code).toBe('INVALID_CODE');
      expect(await count(SESSION_UID, { userId: documentId })).toBe(sessions + 1);
    });

    it('takes a code once for a secret stored with the base32 prefix, as Better Auth reads one imported from elsewhere', async () => {
      const { email, documentId, uri } = await withTwoFactor();
      const secret = new URL(uri).searchParams.get('secret');

      await data.db.query(TWO_FACTOR_UID).update({
        where: { userId: documentId },
        data: {
          secret: await encryptBase32Secret(ctx.server, TEST_SECRET, secret as string),
          lastTotpStep: null,
        },
      });

      const challenges = [await challengeOf(email), await challengeOf(email)];
      const code = await settledCode(uri, 0);

      expect((await post('/two-factor/verify-totp', { code }, challenges[0])).statusCode).toBe(200);

      const replayed = await post('/two-factor/verify-totp', { code }, challenges[1]);

      expect(replayed.statusCode).toBe(401);
      expect(replayed.body.code).toBe('INVALID_CODE');
    });

    it('refuses the previous period`s code once the current one has been used', async () => {
      const { email, documentId, uri } = await withTwoFactor();

      // Only the current code has been used: the previous period's would otherwise be taken
      await forgetUsedPeriod(documentId);

      expect((await verifyWith(email, uri, 0)).statusCode).toBe(200);

      const previous = await verifyWith(email, uri, -1);

      expect(previous.statusCode).toBe(401);
      expect(previous.body.code).toBe('INVALID_CODE');
    });

    it('locks the second factor after ten wrong codes, refuses the right one until the lock ends, and lets it in after', async () => {
      const { email, documentId, uri } = await withTwoFactor();
      const sessions = await count(SESSION_UID, { userId: documentId });
      let challenge = '';

      // A challenge takes a few wrong codes and then wants a new sign-in, so the ten come from three
      for (let attempt = 0; attempt < 10; attempt += 1) {
        if (attempt % 4 === 0) {
          challenge = await challengeOf(email);
        }

        const wrong = await post('/two-factor/verify-totp', { code: '000000' }, challenge);

        expect(wrong.statusCode).toBe(401);

        if (attempt === 8) {
          expect((await rowOf(documentId)).lockedUntil).toBeNull();
        }
      }

      expect((await rowOf(documentId)).lockedUntil).toBeTruthy();

      challenge = await challengeOf(email);

      const locked = await post('/two-factor/verify-totp', { code: totpFromUri(uri) }, challenge);

      expect(locked.statusCode).toBe(429);
      expect(locked.headers['set-auth-token']).toBeUndefined();
      expect(await count(SESSION_UID, { userId: documentId })).toBe(sessions);

      // The lock is a date: once it has passed, the right code is taken and the count starts over
      await data.db.query(TWO_FACTOR_UID).update({
        where: { userId: documentId },
        data: { lockedUntil: new Date(Date.now() - 1000) },
      });

      const after = await post('/two-factor/verify-totp', { code: totpFromUri(uri) }, challenge);

      expect(after.statusCode).toBe(200);
      expect(await rowOf(documentId)).toMatchObject({
        failedVerificationCount: 0,
        lockedUntil: null,
      });
    });

    it('turns two-factor off only for the right password', async () => {
      const { email, documentId, uri } = await withTwoFactor();
      const signedIn = await post(
        '/two-factor/verify-totp',
        { code: totpFromUri(uri) },
        await challengeOf(email)
      );
      const session = cookieOf(signedIn, 'strapi.session_token');

      expect(session).toBeDefined();

      const wrong = await post('/two-factor/disable', { password: 'not-the-password' }, session);

      expect(wrong.statusCode).toBe(400);
      expect((await data.documents(USER_UID).findOne({ documentId })).twoFactorEnabled).toBe(true);

      const none = await post('/two-factor/disable', {}, session);

      expect(none.statusCode).toBe(400);
      expect((await data.documents(USER_UID).findOne({ documentId })).twoFactorEnabled).toBe(true);

      const right = await post('/two-factor/disable', { password: PASSWORD }, session);

      expect(right.statusCode).toBe(200);
      expect((await data.documents(USER_UID).findOne({ documentId })).twoFactorEnabled).toBe(false);
      expect(await count(TWO_FACTOR_UID, { userId: documentId })).toBe(0);
    });
  });
});
