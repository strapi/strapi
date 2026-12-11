/**
 * The Users & Permissions refresh routes, `POST /api/auth/refresh`, `POST /api/auth/logout`,
 * `GET /api/auth/sessions` and `DELETE /api/auth/sessions/:sessionId`, over the whole stack. The
 * first app has them on (with the legacy secret and a completed migration, for the old tokens),
 * the second has them off. The old tokens are minted by a server script
 * (`server/legacy-tokens.js`, which also has the route that answers who a token names).
 */
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queryDb, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createClient, type Client, type Response, type TestApp } from '../../../helpers';
import { bearer, PROFILE_UID, TEST_ORIGIN } from '../utils/constants';
import { compatConfig, mintOldRefreshToken as mintOldRefreshTokenIn } from '../utils/compat';
import { cookiesOf as cookieHeaderOf } from '../utils/cookies';
import {
  emptyTables,
  resetRoles,
  scaffoldEndUsersFixtures,
  seedUpUser as seedUpUserIn,
  setSettings,
  type SeedUpUserOptions,
} from '../utils/end-users-fixtures';
import { ENGINE_UIDS } from '../utils/permissions';
import { clearSentEmails, emailsAfter, setupEndUsersApp } from '../utils/setup-end-users-app';

const LEGACY_ROUTE = '/api/end-users-test/legacy';
const SESSION_UID = 'plugin::end-users.session';
const COOKIE = 'strapi_up_refresh';
const DAY_MS = 24 * 60 * 60 * 1000;
const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

let ctx: TestApp;
let rq: Client;

const seedUpUser = (opts: SeedUpUserOptions) => seedUpUserIn(ctx.server, opts);

const mintOldRefreshToken = (userId: number, deviceId: string) =>
  mintOldRefreshTokenIn(ctx.server, userId, deviceId);

const reset = async () => {
  await emptyTables(ctx.server, [PROFILE_UID, ...ENGINE_UIDS]);
  await resetRoles(ctx.server);
};

const scaffoldSessions = (app: Parameters<typeof scaffoldEndUsersFixtures>[0]) => {
  scaffoldEndUsersFixtures(app);
  scaffoldServerScript(app, path.join(__dirname, 'server/legacy-tokens.js'));
};

const signIn = (
  identifier: string,
  password: string,
  extra: Record<string, unknown> = {},
  headers = {}
) => rq.post('/api/auth/local', { body: { identifier, password, ...extra }, headers });

const refresh = (body: unknown, headers: Record<string, string> = {}) =>
  rq.post('/api/auth/refresh', { body, headers });

const cookiesOf = (res: Response): string[] => res.headers.getSetCookie();

describe('end-users compat: refresh, logout and sessions', () => {
  // A secret built at run time: a literal one would trip secret scanning
  const LEGACY_SECRET = randomBytes(32).toString('hex');
  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'end-users-compat-sessions',
      pluginConfig: {
        ...compatConfig({
          legacyJwt: { secret: LEGACY_SECRET, until: '2099-12-31' },
          refresh: { enabled: true },
        }),
        trustedOrigins: [TEST_ORIGIN],
      },
      scaffold: scaffoldSessions,
    });
    rq = createClient(ctx.server);
  });

  beforeEach(async () => {
    await reset();
    // The migration record the old tokens need, written through the plugin store as the
    // migration will; it also drops the cached read of the cutover
    await runInServer(ctx.server, 'legacy-tokens', 'recordMigration', {
      record: { status: 'completed', cutoverAt: new Date(Date.now() + DAY_MS).toISOString() },
    });
  });

  afterAll(stopAllServers);

  it('returns { jwt, refreshToken, user } and sets the cookie only with httpOnly or the header', async () => {
    const user = await seedUpUser({ email: 'ann@example.com' });

    const plain = await signIn(user.email, user.password);

    expect(plain.status).toBe(200);
    expect(plain.body).toMatchObject({
      jwt: expect.any(String),
      refreshToken: expect.stringMatching(/^r1\./),
      user: { email: user.email },
    });
    // The refresh token is its own value, never the Bearer token that comes with it
    expect(plain.body.refreshToken).not.toBe(plain.body.jwt);
    expect(cookiesOf(plain).join(';')).not.toContain(COOKIE);

    const asked = await signIn(
      user.email,
      user.password,
      {},
      { 'x-strapi-refresh-cookie': 'httpOnly' }
    );

    expect(asked.body.jwt).toEqual(expect.any(String));
    expect(asked.body).not.toHaveProperty('refreshToken');
    expect(cookiesOf(asked).join(';')).toMatch(new RegExp(`${COOKIE}=.*HttpOnly`, 'i'));
  });

  it('refresh rotates and a replay is 401', async () => {
    const user = await seedUpUser({ email: 'bea@example.com' });
    const { body } = await signIn(user.email, user.password);

    const rotated = await refresh({ refreshToken: body.refreshToken });

    expect(rotated.status).toBe(200);
    expect(rotated.body.refreshToken).toEqual(expect.any(String));
    expect(rotated.body.refreshToken).not.toBe(body.refreshToken);
    expect((await rq.get('/api/users/me', { headers: bearer(rotated.body.jwt) })).status).toBe(200);

    const replay = await refresh({ refreshToken: body.refreshToken });

    expect(replay.status).toBe(401);
    expect(replay.body.error.message).toBe('Invalid refresh token');
    expect((await refresh({})).status).toBe(400);
  });

  it('five refreshes with one token give one 200, four 401 and one live session', async () => {
    const racing = async (refreshToken: string) => {
      const answers = await Promise.all(Array.from({ length: 5 }, () => refresh({ refreshToken })));
      const won = answers.filter((answer) => answer.status === 200);

      expect(won).toHaveLength(1);
      expect(answers.filter((answer) => answer.status === 401)).toHaveLength(4);

      return won[0].body.jwt as string;
    };

    const user = await seedUpUser({ email: 'kai@example.com' });
    const { body } = await signIn(user.email, user.password);
    const jwt = await racing(body.refreshToken);

    const listed = await rq.get('/api/auth/sessions', { headers: bearer(jwt) });

    expect(listed.status).toBe(200);
    expect(listed.body.data).toHaveLength(1);

    // The same for an old refresh token: one exchange wins and leaves one session behind
    const other = await seedUpUser({ email: 'lou@example.com' });
    const old = await mintOldRefreshToken(other.id, 'old-device');
    const exchanged = await racing(old.refreshToken);

    expect(
      (await rq.get('/api/auth/sessions', { headers: bearer(exchanged) })).body.data
    ).toHaveLength(1);
  });

  it('in httpOnly mode the refresh token is only in the cookie, and the body holds nothing that refreshes', async () => {
    const user = await seedUpUser({ email: 'ora@example.com' });
    const asked = await signIn(
      user.email,
      user.password,
      {},
      { 'x-strapi-refresh-cookie': 'httpOnly' }
    );
    const cookie = cookieHeaderOf(asked);
    const stored = decodeURIComponent(cookie.split('=').slice(1).join('=').split(';')[0]);

    expect(Object.keys(asked.body).sort()).toEqual(['jwt', 'user']);
    expect(JSON.stringify(asked.body)).not.toContain(stored);

    // A script on the page holds the body: its token is no refresh token...
    const withBody = await refresh({ refreshToken: asked.body.jwt });

    expect(withBody.status).toBe(401);

    // ...and the cookie's value is no Bearer token
    expect((await rq.get('/api/users/me', { headers: bearer(stored) })).status).toBe(401);

    const rotated = await refresh(
      {},
      { cookie, origin: TEST_ORIGIN, 'x-strapi-refresh-cookie': 'httpOnly' }
    );

    expect(rotated.status).toBe(200);
    expect(Object.keys(rotated.body)).toEqual(['jwt']);
    expect(JSON.stringify(rotated.body)).not.toContain(stored);
    expect(cookiesOf(rotated).join(';')).toMatch(new RegExp(`${COOKIE}=r1\\.`));
  });

  it('refresh works from the cookie', async () => {
    const user = await seedUpUser({ email: 'cy@example.com' });
    const asked = await signIn(
      user.email,
      user.password,
      {},
      { 'x-strapi-refresh-cookie': 'httpOnly' }
    );
    const cookie = cookieHeaderOf(asked);

    const res = await refresh(
      {},
      { cookie, origin: TEST_ORIGIN, 'x-strapi-refresh-cookie': 'httpOnly' }
    );

    expect(res.status).toBe(200);
    expect(res.body.jwt).toEqual(expect.any(String));
    expect(res.body).not.toHaveProperty('refreshToken');
    expect(cookiesOf(res).join(';')).toContain(`${COOKIE}=`);
  });

  describe('the absolute lifetime of a session', () => {
    /** Makes the chain of every session of the user start `days` days ago */
    const backdate = (days: number) =>
      queryDb(ctx.server, SESSION_UID, 'updateMany', {
        where: {},
        data: { chainStartedAt: new Date(Date.now() - days * DAY_MS).toISOString() },
      });

    it('refuses a refresh once the first sign-in is 30 days old, even for a session that is in use', async () => {
      const user = await seedUpUser({ email: 'abe@example.com' });
      const { body } = await signIn(user.email, user.password);

      await backdate(31);

      const late = await refresh({ refreshToken: body.refreshToken });

      expect(late.status).toBe(401);
      expect(late.body.error.message).toBe('Invalid refresh token');
      // The session is over, not left to run out
      expect((await rq.get('/api/users/me', { headers: bearer(body.jwt) })).status).toBe(401);
    });

    it('carries the first sign-in through a rotation, so the rotated session still ends with the chain', async () => {
      const user = await seedUpUser({ email: 'bo@example.com' });
      const { body } = await signIn(user.email, user.password);

      await backdate(29);

      const rotated = await refresh({ refreshToken: body.refreshToken });

      expect(rotated.status).toBe(200);

      const [session] = await queryDb<Array<{ chainStartedAt: string; expiresAt: string }>>(
        ctx.server,
        SESSION_UID,
        'findMany',
        { where: {} }
      );
      const started = new Date(session.chainStartedAt).getTime();

      expect(Math.round((Date.now() - started) / DAY_MS)).toBe(29);
      // Not the 14 days a new session would get: the chain's end, a day away
      expect(new Date(session.expiresAt).getTime()).toBeLessThanOrEqual(started + 30 * DAY_MS);

      // The next refresh, after the chain is over, is refused
      await backdate(31);

      expect((await refresh({ refreshToken: rotated.body.refreshToken })).status).toBe(401);
    });

    it('ends a session that is used, with the Bearer token alone, after the chain is over', async () => {
      const user = await seedUpUser({ email: 'cat@example.com' });
      const { body } = await signIn(user.email, user.password);

      expect((await rq.get('/api/users/me', { headers: bearer(body.jwt) })).status).toBe(200);

      await backdate(31);

      expect((await rq.get('/api/users/me', { headers: bearer(body.jwt) })).status).toBe(401);
    });
  });

  it('answers 500 and still clears the cookie when the session could not be ended, then works again', async () => {
    const user = await seedUpUser({ email: 'dov@example.com' });
    const asked = await signIn(
      user.email,
      user.password,
      {},
      { 'x-strapi-refresh-cookie': 'httpOnly' }
    );

    await runInServer(ctx.server, 'legacy-tokens', 'failRevocations', { fail: true });

    try {
      const out = await rq.post('/api/auth/logout', {
        body: {},
        headers: { ...bearer(asked.body.jwt), 'x-strapi-refresh-cookie': 'httpOnly' },
      });

      expect(out.status).toBe(500);
      expect(out.body.error.status).toBe(500);
      expect(JSON.stringify(out.body)).not.toContain('revocation failed in the test');
      expect(cookiesOf(out).join(';')).toMatch(new RegExp(`${COOKIE}=;`));
      // The session was not ended: the client was told so
      expect((await rq.get('/api/users/me', { headers: bearer(asked.body.jwt) })).status).toBe(200);
    } finally {
      await runInServer(ctx.server, 'legacy-tokens', 'failRevocations', { fail: false });
    }

    const out = await rq.post('/api/auth/logout', { body: {}, headers: bearer(asked.body.jwt) });

    expect(out.status).toBe(200);
    expect((await rq.get('/api/users/me', { headers: bearer(asked.body.jwt) })).status).toBe(401);
  });

  it('logout with scope all signs every session out', async () => {
    const user = await seedUpUser({ email: 'dee@example.com' });
    const first = await signIn(user.email, user.password);
    const second = await signIn(user.email, user.password);

    const out = await rq.post('/api/auth/logout', {
      body: { scope: 'all' },
      headers: bearer(first.body.jwt),
    });

    expect(out.status).toBe(200);
    expect(out.body).toEqual({ ok: true });

    for (const { body } of [first, second]) {
      expect((await rq.get('/api/users/me', { headers: bearer(body.jwt) })).status).toBe(401);
    }
  });

  it('a device logout leaves other devices', async () => {
    const user = await seedUpUser({ email: 'eve@example.com' });
    const phone = await signIn(user.email, user.password, { deviceId: 'phone' });
    const laptop = await signIn(user.email, user.password, { deviceId: 'laptop' });

    const out = await rq.post('/api/auth/logout', {
      body: { deviceId: 'laptop' },
      headers: bearer(phone.body.jwt),
    });

    expect(out.status).toBe(200);
    expect((await rq.get('/api/users/me', { headers: bearer(laptop.body.jwt) })).status).toBe(401);
    expect((await rq.get('/api/users/me', { headers: bearer(phone.body.jwt) })).status).toBe(200);
  });

  it('a logout that names another session of the caller ends that one and the caller own', async () => {
    const user = await seedUpUser({ email: 'ida@example.com' });
    const phone = await signIn(user.email, user.password, { deviceId: 'phone' });
    const laptop = await signIn(user.email, user.password, { deviceId: 'laptop' });
    const tablet = await signIn(user.email, user.password, { deviceId: 'tablet' });

    const out = await rq.post('/api/auth/logout', {
      body: { refreshToken: laptop.body.refreshToken },
      headers: bearer(phone.body.jwt),
    });

    expect(out.status).toBe(200);
    // The session the request was made with does not stay open, and neither does the named one
    expect((await rq.get('/api/users/me', { headers: bearer(phone.body.jwt) })).status).toBe(401);
    expect((await rq.get('/api/users/me', { headers: bearer(laptop.body.jwt) })).status).toBe(401);
    // A third one is left alone
    expect((await rq.get('/api/users/me', { headers: bearer(tablet.body.jwt) })).status).toBe(200);
  });

  it("lists, revokes by DELETE, and answers Session not found for another user's session", async () => {
    const ann = await seedUpUser({ email: 'fay@example.com' });
    const bob = await seedUpUser({ email: 'gus@example.com' });
    const phone = await signIn(
      ann.email,
      ann.password,
      { deviceId: 'phone' },
      { 'user-agent': CHROME }
    );
    await signIn(ann.email, ann.password, { deviceId: 'laptop' });
    const bobs = await signIn(bob.email, bob.password, { deviceId: 'other' });

    const listed = await rq.get('/api/auth/sessions', { headers: bearer(phone.body.jwt) });

    expect(listed.status).toBe(200);
    expect(listed.body.data).toHaveLength(2);
    expect(listed.body.data[0]).toMatchObject({
      deviceId: 'phone',
      deviceName: 'Chrome on macOS',
      current: true,
    });

    const [{ id: bobsSession }] = (
      await rq.get('/api/auth/sessions', { headers: bearer(bobs.body.jwt) })
    ).body.data;
    const foreign = await rq.delete(`/api/auth/sessions/${bobsSession}`, {
      headers: bearer(phone.body.jwt),
    });

    expect(foreign.status).toBe(404);
    expect(foreign.body.error.message).toBe('Session not found');

    const laptop = listed.body.data.find(
      (entry: { deviceId: string }) => entry.deviceId === 'laptop'
    );
    const revoked = await rq.delete(`/api/auth/sessions/${laptop.id}`, {
      headers: bearer(phone.body.jwt),
    });

    expect(revoked.status).toBe(200);
    expect(revoked.body).toEqual({ data: {} });
    expect(
      (await rq.get('/api/auth/sessions', { headers: bearer(phone.body.jwt) })).body.data
    ).toHaveLength(1);
  });

  it('an old refresh token from before the cutover exchanges for a session', async () => {
    const user = await seedUpUser({ email: 'hal@example.com' });
    const old = await mintOldRefreshToken(user.id, 'old-device');

    const res = await refresh({ refreshToken: old.refreshToken });

    expect(res.status).toBe(200);
    expect(res.body.jwt).toEqual(expect.any(String));
    expect((await rq.get('/api/users/me', { headers: bearer(res.body.jwt) })).status).toBe(200);

    const listed = await rq.get('/api/auth/sessions', { headers: bearer(res.body.jwt) });

    expect(listed.body.data[0]).toMatchObject({ deviceId: 'old-device', current: true });
    // The old token is spent
    expect((await refresh({ refreshToken: old.refreshToken })).status).toBe(401);
  });

  describe('the old refresh sessions of a user, after the password is changed or the user signs out everywhere', () => {
    const NEW_PASSWORD = ['N3w', 'Passw0rd!long'].join('-');

    it('a password change signs them out', async () => {
      const user = await seedUpUser({ email: 'ned@example.com' });
      const old = await mintOldRefreshToken(user.id, 'old-device');
      const current = await signIn(user.email, user.password);

      const changed = await rq.post('/api/auth/change-password', {
        headers: bearer(current.body.jwt),
        body: {
          currentPassword: user.password,
          password: NEW_PASSWORD,
          passwordConfirmation: NEW_PASSWORD,
        },
      });

      expect(changed.status).toBe(200);
      expect((await refresh({ refreshToken: old.refreshToken })).status).toBe(401);
    });

    it('a password reset signs them out', async () => {
      const user = await seedUpUser({ email: 'olly@example.com' });
      const old = await mintOldRefreshToken(user.id, 'old-device');

      await setSettings(ctx.server, { redirects: { passwordReset: '/reset' } });
      await clearSentEmails(ctx.server);

      expect(
        (await rq.post('/api/auth/forgot-password', { body: { email: user.email } })).status
      ).toBe(200);

      const link = new URL(
        (await emailsAfter(ctx.server, 1, 3000))[0].text?.match(/https?:\/\/\S+/)?.[0] as string
      );
      const reset = await rq.post('/api/auth/reset-password', {
        body: {
          code: link.searchParams.get('code'),
          password: NEW_PASSWORD,
          passwordConfirmation: NEW_PASSWORD,
        },
      });

      await setSettings(ctx.server, { redirects: { passwordReset: null } });

      expect(reset.status).toBe(200);
      expect((await refresh({ refreshToken: old.refreshToken })).status).toBe(401);
    });

    it('signing out everywhere signs them out', async () => {
      const user = await seedUpUser({ email: 'pat@example.com' });
      const old = await mintOldRefreshToken(user.id, 'old-device');
      const current = await signIn(user.email, user.password);

      const out = await rq.post('/api/auth/logout', {
        body: { scope: 'all' },
        headers: bearer(current.body.jwt),
      });

      expect(out.status).toBe(200);
      expect((await refresh({ refreshToken: old.refreshToken })).status).toBe(401);
    });
  });

  it('an old access token is not accepted as a refresh token', async () => {
    const user = await seedUpUser({ email: 'mia@example.com' });
    const current = await signIn(user.email, user.password);
    const old = await mintOldRefreshToken(user.id, 'old-device');

    const res = await refresh({ refreshToken: old.accessToken });

    expect(res.status).toBe(401);
    expect(res.body.error.message).toBe('Invalid refresh token');

    // No session was made for it
    const listed = await rq.get('/api/auth/sessions', { headers: bearer(current.body.jwt) });

    expect(listed.body.data).toHaveLength(1);
  });

  it('an old access token works as a Bearer token', async () => {
    const user = await seedUpUser({ email: 'ivy@example.com' });
    const old = await mintOldRefreshToken(user.id, 'old-device');

    const res = await rq.get(LEGACY_ROUTE, { headers: bearer(old.accessToken) });

    expect(res.status).toBe(200);
    expect(res.body.documentId).toBe(user.documentId);
  });
});

describe('end-users compat: refresh routes off', () => {
  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'end-users-compat-sessions-off',
      pluginConfig: { ...compatConfig(), trustedOrigins: [TEST_ORIGIN] },
      scaffold: scaffoldSessions,
    });
    rq = createClient(ctx.server);
  });

  afterAll(stopAllServers);

  it('answers 404 on refresh, logout and sessions with refresh off', async () => {
    const user = await seedUpUser({ email: 'jon@example.com' });
    const { body } = await signIn(user.email, user.password);

    expect(body).not.toHaveProperty('refreshToken');

    const headers = bearer(body.jwt);

    expect((await refresh({ refreshToken: body.jwt })).status).toBe(404);
    expect((await rq.post('/api/auth/logout', { body: {}, headers })).status).toBe(404);
    expect((await rq.get('/api/auth/sessions', { headers })).status).toBe(404);
    expect((await rq.delete('/api/auth/sessions/anything', { headers })).status).toBe(404);
  });
});
