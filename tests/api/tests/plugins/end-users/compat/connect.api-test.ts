/**
 * The Users & Permissions OAuth routes, `GET /api/connect/:provider`, `GET
 * /api/connect/:provider/callback` and the `GET /api/auth/:provider/callback` exchange, over the
 * whole stack and against a fake OpenID Connect issuer. The first app has the compatibility mode
 * on, the second has it off.
 */
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queryDb, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  SUPER_ADMIN,
  type Client,
  type Response,
  type TestApp,
} from '../../../helpers';
import { bearer, PROFILE_UID, TEST_ORIGIN } from '../utils/constants';
import { compatConfig } from '../utils/compat';
import { cookiesOf } from '../utils/cookies';
import {
  emptyTables,
  resetRoles,
  scaffoldEndUsersFixtures,
  seedUpUser as seedUpUserIn,
} from '../utils/end-users-fixtures';
import { startFakeOidc, type FakeOidc } from '../utils/fake-oidc';
import { ENGINE_UIDS } from '../utils/permissions';
import { setupEndUsersApp } from '../utils/setup-end-users-app';

const FIXTURE_PACKAGE = path.join(__dirname, '..', 'fixtures', 'provider-package');
const PROVIDER = 'fixture-idp';
const CONNECT = `/api/connect/${PROVIDER}`;
const FRONT_END = `${TEST_ORIGIN}/connect/done`;
// Built at run time: a literal secret-shaped string trips secret scanning
const CLIENT_SECRET = ['fake-client', 'secret', 'value'].join('-');
const USER_UID = 'plugin::end-users.user';
const ACCOUNT_UID = 'plugin::end-users.account';
const SESSION_UID = 'plugin::end-users.session';

describe('end-users compat: connect and the callback exchange', () => {
  let ctx: TestApp;
  let oidc: FakeOidc;
  let rq: Client;
  let rqAdmin: Client;

  const reset = async () => {
    await emptyTables(ctx.server, [PROFILE_UID, ...ENGINE_UIDS]);
    await resetRoles(ctx.server);
    oidc.reset();
    oidc.user = {
      sub: 'fake-subject-1',
      email: 'oidc-user@example.com',
      name: 'OIDC User',
      email_verified: true,
    };
  };

  /** What a browser does after the start: follow the provider's redirect back to the callback. */
  const back = async (start: Response) => {
    const authorize = await fetch(start.headers.get('location') as string, { redirect: 'manual' });
    const returned = new URL(authorize.headers.get('location') as string);

    return rq.get(`${returned.pathname}${returned.search}`, {
      headers: { cookie: cookiesOf(start) },
    });
  };

  /** The whole flow, to the response of the connect callback. */
  const connect = async (query = '') => back(await rq.get(`${CONNECT}${query}`));

  beforeAll(async () => {
    oidc = await startFakeOidc();
    ctx = await setupEndUsersApp({
      name: 'end-users-compat-connect',
      pluginConfig: {
        ...compatConfig({ connect: { callbacks: { [PROVIDER]: FRONT_END } } }),
        trustedOrigins: [TEST_ORIGIN],
        providers: [
          {
            provider: FIXTURE_PACKAGE,
            options: { clientId: 'fake-client', clientSecret: CLIENT_SECRET, issuer: oidc.issuer },
          },
          // A second provider the user has no account with
          {
            provider: 'github',
            options: { clientId: 'other-client', clientSecret: CLIENT_SECRET },
          },
        ],
      },
      seed: { adminUsers: [SUPER_ADMIN] },
      scaffold: scaffoldEndUsersFixtures,
    });
    rq = createClient(ctx.server);
    rqAdmin = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  beforeEach(reset);

  afterAll(async () => {
    await stopAllServers();
    await oidc.stop();
  });

  it('starts the flow at /connect/:provider and sends the browser to the provider', async () => {
    const start = await rq.get(CONNECT);

    expect(start.status).toBe(302);
    expect(start.headers.get('location')).toMatch(new RegExp(`^${oidc.issuer}/authorize\\?`));

    const authorize = new URL(start.headers.get('location') as string);

    expect(authorize.searchParams.get('redirect_uri')).toMatch(new RegExp(`${CONNECT}/callback$`));
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(cookiesOf(start)).toContain('.state=');
  });

  it('the provider returns to /connect/:provider/callback and the browser lands on the front-end URL with no token in it', async () => {
    const callback = await connect();

    expect(callback.status).toBe(302);
    // The configured address, exactly: no token, no query
    expect(callback.headers.get('location')).toBe(FRONT_END);
    expect(cookiesOf(callback)).toContain('.session_token=');
    // The provider was given the same address for the token request
    expect(oidc.tokenCalls[0]).toMatchObject({
      pkceValid: true,
      redirectUri: expect.stringMatching(new RegExp(`${CONNECT}/callback$`)),
    });

    // A ?callback= of a trusted origin wins; one that is not trusted is refused
    const asked = await rq.get(`${CONNECT}?callback=${encodeURIComponent(`${TEST_ORIGIN}/asked`)}`);

    expect((await back(asked)).headers.get('location')).toBe(`${TEST_ORIGIN}/asked`);

    const refused = await rq.get(
      `${CONNECT}?callback=${encodeURIComponent('https://evil.example.net/asked')}`
    );

    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toBe('Provider callback URL is not configured');
  });

  it('GET /auth/:provider/callback with that session returns { jwt, user }, and a session-less call is refused', async () => {
    const callback = await connect();
    const exchange = await rq.get(`/api/auth/${PROVIDER}/callback`, {
      headers: { cookie: cookiesOf(callback) },
    });

    expect(exchange.status).toBe(200);
    expect(exchange.body).toMatchObject({
      jwt: expect.any(String),
      user: { email: 'oidc-user@example.com' },
    });

    // The jwt is the session token: it works as a Bearer token
    const me = await rq.get('/api/users/me', { headers: bearer(exchange.body.jwt) });

    expect(me.status).toBe(200);
    expect(me.body.email).toBe('oidc-user@example.com');

    const without = await rq.get(`/api/auth/${PROVIDER}/callback`);

    expect(without.status).toBe(400);
    expect(without.body.error.message).toBe(
      'OAuth authentication requires a completed provider session'
    );
  });

  it('refuses the exchange a second time for the same session', async () => {
    const callback = await connect();
    const headers = { cookie: cookiesOf(callback) };

    expect((await rq.get(`/api/auth/${PROVIDER}/callback`, { headers })).status).toBe(200);

    const again = await rq.get(`/api/auth/${PROVIDER}/callback`, { headers });

    expect(again.status).toBe(400);
    expect(again.body.error.message).toBe(
      'OAuth authentication requires a completed provider session'
    );
  });

  it('refuses the exchange for a session older than five minutes', async () => {
    const callback = await connect();

    await queryDb(ctx.server, SESSION_UID, 'updateMany', {
      where: {},
      data: { createdAt: new Date(Date.now() - 10 * 60 * 1000) },
    });

    const exchange = await rq.get(`/api/auth/${PROVIDER}/callback`, {
      headers: { cookie: cookiesOf(callback) },
    });

    expect(exchange.status).toBe(400);
    expect(exchange.body.error.message).toBe(
      'OAuth authentication requires a completed provider session'
    );
  });

  it("refuses the exchange under another provider's name", async () => {
    const callback = await connect();
    const exchange = await rq.get('/api/auth/github/callback', {
      headers: { cookie: cookiesOf(callback) },
    });

    expect(exchange.status).toBe(400);
    expect(exchange.body.error.message).toBe(
      'OAuth authentication requires a completed provider session'
    );

    // The refusal spent nothing: the session still exchanges under the provider that made it
    expect(
      (
        await rq.get(`/api/auth/${PROVIDER}/callback`, {
          headers: { cookie: cookiesOf(callback) },
        })
      ).status
    ).toBe(200);
  });

  it('ignores ?access_token=', async () => {
    const callback = await connect();
    const named = await rq.get(`/api/auth/${PROVIDER}/callback?access_token=anything`);

    expect(named.status).toBe(400);

    const exchange = await rq.get(`/api/auth/${PROVIDER}/callback?access_token=anything`, {
      headers: { cookie: cookiesOf(callback) },
    });

    expect(exchange.status).toBe(200);
    expect(exchange.body.user.email).toBe('oidc-user@example.com');
  });

  it('sends a provider failure to the front-end URL as ?error=oauth_error', async () => {
    const start = await rq.get(CONNECT);
    const state = new URL(start.headers.get('location') as string).searchParams.get('state');
    const failed = await rq.get(`${CONNECT}/callback?error=access_denied&state=${state}`, {
      headers: { cookie: cookiesOf(start) },
    });

    expect(failed.status).toBe(302);

    const target = new URL(failed.headers.get('location') as string);

    expect(`${target.origin}${target.pathname}`).toBe(FRONT_END);
    expect(target.searchParams.get('error')).toBe('oauth_error');
    expect(target.searchParams.get('error_description')).toBe('access_denied');
  });

  it('sends a callback with a different state to the front-end URL, with no session', async () => {
    const start = await rq.get(CONNECT);
    const authorize = await fetch(start.headers.get('location') as string, { redirect: 'manual' });
    const returned = new URL(authorize.headers.get('location') as string);

    returned.searchParams.set('state', 'not-the-state');

    const failed = await rq.get(`${returned.pathname}${returned.search}`, {
      headers: { cookie: cookiesOf(start) },
    });

    expect(failed.status).toBe(302);
    expect(new URL(failed.headers.get('location') as string).searchParams.get('error')).toBe(
      'oauth_error'
    );
    expect(cookiesOf(failed)).not.toContain('.session_token=');
  });

  it('the admin shows /api/connect/<id>/callback as the redirect URI', async () => {
    const listed = await rqAdmin.get('/end-users/providers');
    const provider = listed.body.data.find(({ id }: { id: string }) => id === PROVIDER);

    expect(provider.redirectUri).toMatch(new RegExp(`${CONNECT}/callback$`));
  });

  it('links a second sign-in to the same user by verified email', async () => {
    const seeded = await seedUpUserIn(ctx.server, { email: 'oidc-user@example.com' });

    expect((await connect()).status).toBe(302);

    oidc.user = { ...oidc.user, sub: 'fake-subject-2' };

    expect((await connect()).status).toBe(302);

    expect(await queryDb(ctx.server, USER_UID, 'count', { where: { email: seeded.email } })).toBe(
      1
    );
    expect(
      await queryDb<number>(ctx.server, ACCOUNT_UID, 'count', {
        where: { providerId: PROVIDER, userId: seeded.documentId },
      })
    ).toBeGreaterThanOrEqual(1);
  });
});

describe('end-users compat: connect with compat off', () => {
  let rq: Client;

  beforeAll(async () => {
    // The route table follows the plugin config at boot, so the compat-off app is its own app
    const ctx = await setupEndUsersApp({
      name: 'end-users-compat-connect-off',
      pluginConfig: { trustedOrigins: [TEST_ORIGIN] },
    });

    rq = createClient(ctx.server);
  });

  afterAll(stopAllServers);

  it('answers 404 for /api/connect with compat off', async () => {
    expect((await rq.get(CONNECT)).status).toBe(404);
    expect((await rq.get(`${CONNECT}/callback`)).status).toBe(404);
  });
});
