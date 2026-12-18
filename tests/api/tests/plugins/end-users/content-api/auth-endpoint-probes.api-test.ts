/**
 * Every default-on native endpoint of Better Auth, with and without a session: the ones that need
 * a session answer 401 to a caller with none, run for a signed-in one, and the public ones are not
 * turned away for want of one. Also what no user can read of another's provider tokens, and ten
 * simultaneous sign-ups for one address.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { bearer, TEST_PASSWORD as PASSWORD, USER_UID } from '../utils/constants';
import {
  endpointKit,
  FROM_FRONT_END,
  NEW_PASSWORD,
  setupEndpointsApp,
} from '../utils/content-api-auth';
import { until } from '../utils/content-api-request';
import { clearSentEmails, sentEmails } from '../utils/setup-end-users-app';

const ACCOUNT_UID = 'plugin::end-users.account';

let ctx: TestApp;

const { rq, data, count, signUp, signedUp, profileOf } = endpointKit(() => ctx.server);

describe('end-users: the plugin endpoints, over the whole stack', () => {
  beforeAll(async () => {
    ctx = await setupEndpointsApp('auth-probes');
  });

  afterAll(stopAllServers);

  describe('every default-on native endpoint, with and without a session', () => {
    type Probe = {
      method: 'GET' | 'POST';
      path: string;
      body?: Record<string, unknown>;
      /** What a caller with a session is answered: the endpoint ran, and the body was judged */
      signedIn: number[];
    };

    // The endpoints that need a session. A body that would be valid goes along, so the answer
    // says "who are you" and not "what is this body".
    const PROTECTED: Probe[] = [
      { method: 'GET', path: '/list-sessions', signedIn: [200] },
      { method: 'GET', path: '/list-accounts', signedIn: [200] },
      { method: 'GET', path: '/account-info?accountId=not-an-account', signedIn: [400, 404] },
      { method: 'POST', path: '/update-session', body: {}, signedIn: [400] },
      { method: 'POST', path: '/update-user', body: { name: 'Probed' }, signedIn: [200] },
      {
        method: 'POST',
        path: '/change-password',
        body: { currentPassword: 'not-the-password', newPassword: NEW_PASSWORD },
        signedIn: [400],
      },
      {
        method: 'POST',
        path: '/change-email',
        body: { newEmail: 'probe-moved@example.com' },
        // A user whose address is not confirmed yet is refused, after the session check
        signedIn: [403],
      },
      {
        method: 'POST',
        path: '/revoke-session',
        body: { token: 'not-a-token' },
        signedIn: [200, 400],
      },
      { method: 'POST', path: '/revoke-other-sessions', body: {}, signedIn: [200] },
      {
        method: 'POST',
        path: '/link-social',
        body: { provider: 'not-a-provider' },
        signedIn: [400, 404],
      },
      {
        method: 'POST',
        path: '/unlink-account',
        body: { providerId: 'not-a-provider', accountId: 'not-an-account' },
        signedIn: [400],
      },
      {
        method: 'POST',
        path: '/get-access-token',
        body: { accountId: 'not-an-account' },
        signedIn: [400, 404],
      },
      {
        method: 'POST',
        path: '/refresh-token',
        body: { accountId: 'not-an-account' },
        signedIn: [400, 404],
      },
      {
        method: 'POST',
        path: '/two-factor/get-totp-uri',
        body: { password: PASSWORD },
        signedIn: [400],
      },
      {
        method: 'POST',
        path: '/two-factor/generate-backup-codes',
        body: { password: PASSWORD },
        signedIn: [400],
      },
      {
        method: 'POST',
        path: '/two-factor/disable',
        body: { password: PASSWORD },
        signedIn: [200],
      },
    ];

    // These take the challenge a password sign-in leaves, or a session: with neither they say so
    const SECOND_FACTOR: Probe[] = [
      { method: 'POST', path: '/two-factor/send-otp', body: {}, signedIn: [200] },
      {
        method: 'POST',
        path: '/two-factor/verify-otp',
        body: { code: '000000' },
        signedIn: [400, 401],
      },
      {
        method: 'POST',
        path: '/two-factor/verify-totp',
        body: { code: '000000' },
        signedIn: [400],
      },
      {
        method: 'POST',
        path: '/two-factor/verify-backup-code',
        body: { code: 'not-a-code' },
        signedIn: [400],
      },
    ];

    // What anyone may call, with no session: sign-in and sign-up, the reset and verify links, the
    // health and error pages. Each is answered, and none is a 401 for want of a session.
    const PUBLIC: Array<Omit<Probe, 'signedIn'>> = [
      {
        method: 'POST',
        path: '/sign-up/email',
        body: { email: 'probe-public@example.com', password: PASSWORD, name: 'P' },
      },
      {
        method: 'POST',
        path: '/sign-in/email',
        body: { email: 'nobody@example.com', password: 'not-the-password' },
      },
      {
        method: 'POST',
        path: '/sign-in/username',
        body: { username: 'nobody', password: 'not-the-password' },
      },
      { method: 'POST', path: '/request-password-reset', body: { email: 'nobody@example.com' } },
      {
        method: 'POST',
        path: '/reset-password',
        body: { token: 'nope', newPassword: NEW_PASSWORD },
      },
      { method: 'POST', path: '/send-verification-email', body: { email: 'nobody@example.com' } },
      { method: 'POST', path: '/is-username-available', body: { username: 'probe_free' } },
      { method: 'GET', path: '/get-session' },
      { method: 'GET', path: '/verify-email?token=nope' },
      { method: 'GET', path: '/reset-password/nope?callbackURL=/reset' },
      { method: 'GET', path: '/ok' },
      { method: 'GET', path: '/error' },
    ];

    const call = (
      { method, path, body }: Pick<Probe, 'method' | 'path' | 'body'>,
      headers: Record<string, string> = {}
    ) =>
      method === 'GET'
        ? rq.get(`/api/auth${path}`, { headers })
        : rq.post(`/api/auth${path}`, { body: body ?? {}, headers });

    /** What each endpoint answered, by method and path, so one failure shows them all */
    const statusesOf = async (
      probes: Array<Pick<Probe, 'method' | 'path' | 'body'>>,
      headers: Record<string, string>
    ) => {
      const seen: Record<string, string> = {};

      for (const probe of probes) {
        const res = await call(probe, headers);

        seen[`${probe.method} ${probe.path}`] = `${res.statusCode} ${res.body?.code ?? ''}`.trim();
      }

      return seen;
    };

    const everyKey = <T>(probes: Array<Pick<Probe, 'method' | 'path'>>, value: T) =>
      Object.fromEntries(probes.map(({ method, path }) => [`${method} ${path}`, value]));

    /** The status alone: Better Auth gives some 401s a code and some none */
    const statusOnly = (seen: Record<string, string>) =>
      Object.fromEntries(Object.entries(seen).map(([key, answer]) => [key, answer.split(' ')[0]]));

    // The revoke-sessions probe is last: it is the one that signs a caller out
    const NEEDING_A_SESSION = [...PROTECTED, { method: 'POST' as const, path: '/revoke-sessions' }];

    it('answers 401 to each endpoint that needs a session when none is sent', async () => {
      expect(statusOnly(await statusesOf(NEEDING_A_SESSION, FROM_FRONT_END))).toEqual(
        everyKey(NEEDING_A_SESSION, '401')
      );
    });

    it('answers 401 to each endpoint that needs a session when the token names none', async () => {
      const seen = await statusesOf(NEEDING_A_SESSION, {
        ...FROM_FRONT_END,
        ...bearer('not-a-session-token'),
      });

      expect(statusOnly(seen)).toEqual(everyKey(NEEDING_A_SESSION, '401'));
    });

    it('runs each of them for a signed-in user', async () => {
      const { cookie } = await signedUp();
      const seen = await statusesOf(PROTECTED, { ...FROM_FRONT_END, cookie });

      // The answer for each is one the endpoint gives a caller it knows: the call got past the
      // session check and was judged on its body
      expect(
        Object.fromEntries(
          PROTECTED.map(({ method, path, signedIn }) => [
            `${method} ${path}`,
            signedIn.includes(Number(seen[`${method} ${path}`].split(' ')[0])),
          ])
        )
      ).toEqual(everyKey(PROTECTED, true));
    });

    it('answers 401 to the second-factor endpoints without a challenge or a session, and judges the body for a session', async () => {
      const { cookie } = await signedUp();

      expect(await statusesOf(SECOND_FACTOR, FROM_FRONT_END)).toEqual(
        everyKey(SECOND_FACTOR, '401 INVALID_TWO_FACTOR_COOKIE')
      );

      // send-otp is left out: it has a test of its own below
      const judged = SECOND_FACTOR.filter(({ path }) => path !== '/two-factor/send-otp');
      const seen = await statusesOf(judged, { ...FROM_FRONT_END, cookie });

      expect(
        Object.fromEntries(
          judged.map(({ method, path, signedIn }) => [
            `${method} ${path}`,
            signedIn.includes(Number(seen[`${method} ${path}`].split(' ')[0])),
          ])
        )
      ).toEqual(everyKey(judged, true));
    });

    it('accepts a session for send-otp even when the user has no second factor: Better Auth sends the code', async () => {
      const { email, cookie } = await signedUp();

      await clearSentEmails(ctx.server);

      const res = await call(
        { method: 'POST', path: '/two-factor/send-otp', body: {} },
        { ...FROM_FRONT_END, cookie }
      );

      expect(res.statusCode).toBe(200);
      await until(async () => (await sentEmails(ctx.server)).some((sent) => sent.to === email), {
        what: 'the one-time code email',
      });
    });

    it('ends every session of the caller on revoke-sessions, and the same cookie is then refused', async () => {
      const { cookie } = await signedUp();
      const headers = { ...FROM_FRONT_END, cookie };

      expect(
        (await call({ method: 'POST', path: '/revoke-sessions', body: {} }, headers)).statusCode
      ).toBe(200);
      expect((await call({ method: 'GET', path: '/list-sessions' }, headers)).statusCode).toBe(401);
    });

    it('does not turn the public endpoints away for want of a session', async () => {
      const seen = await statusesOf(PUBLIC, FROM_FRONT_END);

      // Each answers what it answers a stranger: a bad credential or token is a 401 or a 400 with
      // the endpoint's own code, never the bare "who are you" of a missing session
      expect(seen).toEqual({
        'POST /sign-up/email': '200',
        'POST /sign-in/email': '401 INVALID_EMAIL_OR_PASSWORD',
        'POST /sign-in/username': '401 INVALID_USERNAME_OR_PASSWORD',
        'POST /request-password-reset': '200',
        'POST /reset-password': '400 INVALID_TOKEN',
        'POST /send-verification-email': '200',
        'POST /is-username-available': '200',
        'GET /get-session': '200',
        'GET /verify-email?token=nope': '401 INVALID_TOKEN',
        'GET /reset-password/nope?callbackURL=/reset': '302',
        'GET /ok': '200',
        'GET /error': '200',
      });
    });

    it('answers 404 to a path Better Auth does not have', async () => {
      for (const path of ['/nothing', '/two-factor/nothing', '/sign-in/nothing']) {
        expect((await rq.get(`/api/auth${path}`)).statusCode).toBe(404);
      }
    });

    it('never shows one user the provider tokens of another', async () => {
      const mine = await signedUp();
      const theirs = await signedUp();
      const secret = `access-${randomBytes(8).toString('hex')}`;

      // A provider account of the other user, with tokens, as a sign-in through a provider leaves it
      const theirAccount = await data.documents(ACCOUNT_UID).create({
        data: {
          userId: theirs.documentId,
          providerId: 'some-idp',
          accountId: 'their-subject',
          accessToken: secret,
          refreshToken: `refresh-${secret}`,
        },
      });
      const asMe = { ...FROM_FRONT_END, cookie: mine.cookie };
      const attempts = [
        rq.post('/api/auth/get-access-token', {
          body: { accountId: theirAccount.documentId },
          headers: asMe,
        }),
        rq.post('/api/auth/get-access-token', {
          body: { accountId: theirAccount.documentId, userId: theirs.documentId },
          headers: asMe,
        }),
        rq.post('/api/auth/refresh-token', {
          body: { accountId: theirAccount.documentId, userId: theirs.documentId },
          headers: asMe,
        }),
        rq.get(`/api/auth/account-info?accountId=${theirAccount.documentId}`, { headers: asMe }),
      ];

      for (const res of await Promise.all(attempts)) {
        expect(JSON.stringify(res.body)).not.toContain(secret);
        expect([400, 403, 404]).toContain(res.statusCode);
      }

      // The other user's accounts never show in this user's list, and a list never carries a token
      const list = await rq.get('/api/auth/list-accounts', { headers: { cookie: mine.cookie } });

      expect(list.body.map((account: { providerId: string }) => account.providerId)).toEqual([
        'credential',
      ]);
      expect(JSON.stringify(list.body)).not.toMatch(/accessToken|refreshToken|password/);
    });
  });

  describe('sign-up, in parallel', () => {
    it('lets one of ten simultaneous sign-ups for an address through, however its case is spelled, and makes one user and one profile', async () => {
      // Case only: padding is refused by validation before the duplicate check could be reached
      const spellings = ['parallel@example.com', 'Parallel@Example.com', 'PARALLEL@EXAMPLE.COM'];
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, index) => signUp(spellings[index % spellings.length]))
      );
      const statuses = results.map(({ statusCode }) => statusCode);

      expect(statuses.filter((status) => status === 200)).toHaveLength(1);
      // The others are refused as a client error, whichever database sits underneath
      expect(
        statuses.filter((status) => status !== 200).every((status) => status >= 400 && status < 500)
      ).toBe(true);
      expect(await count(USER_UID, { email: 'parallel@example.com' })).toBe(1);

      const user = await data
        .documents(USER_UID)
        .findFirst({ filters: { email: 'parallel@example.com' } });

      expect(await profileOf(user.documentId)).toHaveLength(1);
      expect(await count(ACCOUNT_UID, { userId: user.documentId })).toBe(1);
    });
  });
});
