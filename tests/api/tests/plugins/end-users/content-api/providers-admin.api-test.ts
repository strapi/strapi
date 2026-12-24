/**
 * Sign-in providers, over the whole stack: configured in the admin (or in `config/plugins.ts`),
 * then used to sign in against a fake OpenID Connect issuer. OAuth is the one thing that needs a
 * server of its own: the issuer runs in the test process (`utils/fake-oidc.ts`), is started before
 * each app and stopped after it. Each `describe` has an app of its own. Who a provider may sign in
 * as, and what it writes on sign-in, are in `providers-linking.api-test.ts`, so the four apps start
 * on two parallel workers.
 *
 * What the service does with a body, a secret or a failed reload is in the unit tests
 * (`provider.vitest.test.ts`); here is what only shows against Better Auth and a real issuer.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documents, queryDb, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  SUPER_ADMIN,
  type Client,
  type Response,
  type TestApp,
} from '../../../helpers';
import { TEST_ORIGIN, TEST_PASSWORD as PASSWORD } from '../utils/constants';
import { cookiesOf, jar } from '../utils/cookies';
import { startFakeOidc, type FakeOidc } from '../utils/fake-oidc';
import { setupEndUsersApp } from '../utils/setup-end-users-app';

const PROVIDERS = '/end-users/providers';
const FROM_FRONT_END = { Origin: TEST_ORIGIN };
// Built at run time: a literal secret-shaped string trips secret scanning
const CLIENT_SECRET = ['fake-client', 'secret', 'value'].join('-');
const USER_UID = 'plugin::end-users.user';
const ACCOUNT_UID = 'plugin::end-users.account';

/** The fixture package, named by its path: nothing is installed in the test app. */
const FIXTURE_PACKAGE = path.join(__dirname, '..', 'fixtures', 'provider-package');

describe('end-users: sign-in providers', () => {
  describe('configured in the admin', () => {
    let ctx: TestApp;
    let oidc: FakeOidc;
    let rq: Client;
    let rqAdmin: Client;

    /**
     * What a browser does to sign in or link through a provider: ask the engine where to go
     * (`start`), let the issuer approve and send it back, then answer the issuer's redirect.
     * Answers the response of the engine's callback.
     */
    const throughIssuer = async (start: Response, cookie = '') => {
      expect(start.status).toBe(200);

      const authorize = await fetch(start.body.url, { redirect: 'manual' });
      const back = new URL(authorize.headers.get('location') as string);

      return rq.get(`${back.pathname}${back.search}`, {
        headers: { cookie: jar(cookie, cookiesOf(start)) },
      });
    };

    const signInThrough = (provider: string) =>
      rq
        .post('/api/auth/sign-in/social', {
          body: { provider, callbackURL: `${TEST_ORIGIN}/done`, disableRedirect: true },
          headers: FROM_FRONT_END,
        })
        .then((start) => throughIssuer(start));

    const count = (uid: `plugin::${string}.${string}`, where: Record<string, unknown> = {}) =>
      queryDb<number>(ctx.server, uid, 'count', { where });

    beforeAll(async () => {
      oidc = await startFakeOidc();
      ctx = await setupEndUsersApp({
        name: 'end-users-providers-admin',
        pluginConfig: { trustedOrigins: [TEST_ORIGIN], providers: [FIXTURE_PACKAGE] },
        seed: { adminUsers: [SUPER_ADMIN] },
      });
      rq = createClient(ctx.server);
      rqAdmin = await createAdminClient(ctx.server, SUPER_ADMIN);
    });

    afterAll(async () => {
      await stopAllServers();
      await oidc.stop();
    });

    it('creates an OIDC provider, and a user signs in through it', async () => {
      const created = await rqAdmin.post(PROVIDERS, {
        body: {
          id: 'fake-idp',
          name: 'Fake IdP',
          discoveryUrl: oidc.discoveryUrl,
          clientId: 'fake-client',
          clientSecret: CLIENT_SECRET,
        },
      });

      expect(created.status).toBe(200);
      expect(created.body.data).toMatchObject({
        id: 'fake-idp',
        kind: 'oidc',
        status: 'ready',
        clientSecretSet: true,
        redirectUri: expect.stringMatching(/\/api\/auth\/callback\/fake-idp$/),
      });
      // The secret is never in an answer
      expect(JSON.stringify(created.body)).not.toContain(CLIENT_SECRET);
      expect(JSON.stringify((await rqAdmin.get(PROVIDERS)).body)).not.toContain(CLIENT_SECRET);

      oidc.user = {
        sub: 'fake-subject-1',
        email: 'oidc-user@example.com',
        name: 'OIDC User',
        email_verified: true,
      };

      const callback = await signInThrough('fake-idp');

      expect(callback.status).toBe(302);
      expect(callback.headers.get('location')).toContain(TEST_ORIGIN);
      expect(cookiesOf(callback)).toContain('strapi.session_token=');

      const user = await documents(ctx.server, USER_UID, 'findFirst', {
        filters: { email: 'oidc-user@example.com' },
      });

      expect(user).toMatchObject({ email: 'oidc-user@example.com', name: 'OIDC User' });
      expect(
        await count(ACCOUNT_UID, {
          providerId: 'fake-idp',
          accountId: 'fake-subject-1',
        })
      ).toBe(1);

      // The code was redeemed with a PKCE verifier that matches the challenge, and with the
      // secret as it was typed (the stored one is encrypted)
      expect(oidc.authorizeCalls[0]).toMatchObject({ code_challenge_method: 'S256' });
      expect(oidc.tokenCalls).toHaveLength(1);
      expect(oidc.tokenCalls[0]).toMatchObject({
        pkceValid: true,
        clientId: 'fake-client',
        clientSecret: CLIENT_SECRET,
      });
    });

    it('links the provider to a signed-in user, and unlinks it, but never the last account', async () => {
      const email = 'linker@example.com';
      const up = await rq.post('/api/auth/sign-up/email', {
        body: { email, password: PASSWORD, name: 'Linker' },
        headers: FROM_FRONT_END,
      });

      expect(up.status).toBe(200);

      const session = cookiesOf(up);

      oidc.user = { sub: 'fake-subject-2', email, name: 'Linker', email_verified: true };

      const start = await rq.post('/api/auth/link-social', {
        body: { provider: 'fake-idp', callbackURL: `${TEST_ORIGIN}/done`, disableRedirect: true },
        headers: { ...FROM_FRONT_END, cookie: session },
      });
      const linked = await throughIssuer(start, session);

      expect(linked.status).toBe(302);

      const accounts = await rq.get('/api/auth/list-accounts', { headers: { cookie: session } });

      expect(accounts.status).toBe(200);
      expect(
        accounts.body.map((account: { providerId: string }) => account.providerId).sort()
      ).toEqual(['credential', 'fake-idp']);

      // Better Auth unlinks by the id of the account row (the document id), not by provider
      const unlink = (providerId: string) =>
        rq.post('/api/auth/unlink-account', {
          body: {
            accountId: accounts.body.find(
              (account: { providerId: string }) => account.providerId === providerId
            ).id,
          },
          headers: { ...FROM_FRONT_END, cookie: session },
        });

      expect((await unlink('fake-idp')).status).toBe(200);

      const last = await unlink('credential');

      expect(last.status).toBe(400);

      const after = await rq.get('/api/auth/list-accounts', { headers: { cookie: session } });

      expect(after.body.map((account: { providerId: string }) => account.providerId)).toEqual([
        'credential',
      ]);
    });

    it('configures a provider package by name through the admin, and signs in through it', async () => {
      const listed = (await rqAdmin.get(PROVIDERS)).body.data;

      expect(
        listed.find((provider: { id: string }) => provider.id === 'fixture-idp')
      ).toMatchObject({
        source: 'admin',
        kind: 'oidc',
        status: 'disabled',
      });

      // The issuer field is required, and the answer says which
      const missing = await rqAdmin.put(`${PROVIDERS}/fixture-idp`, {
        body: { clientId: 'fixture-client', clientSecret: CLIENT_SECRET },
      });

      expect(missing.status).toBe(400);
      expect(JSON.stringify(missing.body)).toContain('issuer');
      expect(JSON.stringify(missing.body)).not.toContain(CLIENT_SECRET);

      const saved = await rqAdmin.put(`${PROVIDERS}/fixture-idp`, {
        body: {
          clientId: 'fixture-client',
          clientSecret: CLIENT_SECRET,
          fields: { issuer: oidc.issuer },
        },
      });

      expect(saved.status).toBe(200);
      expect(saved.body.data).toMatchObject({ status: 'ready', fields: { issuer: oidc.issuer } });

      oidc.user = {
        sub: 'fake-subject-3',
        email: 'fixture-user@example.com',
        name: 'Fixture User',
        email_verified: true,
      };

      const callback = await signInThrough('fixture-idp');

      expect(callback.status).toBe(302);
      expect(
        await count(ACCOUNT_UID, {
          providerId: 'fixture-idp',
          accountId: 'fake-subject-3',
        })
      ).toBe(1);
    });
  });

  describe('configured in config/plugins.ts', () => {
    let oidc: FakeOidc;
    let rqAdmin: Client;

    beforeAll(async () => {
      oidc = await startFakeOidc();

      const ctx = await setupEndUsersApp({
        name: 'end-users-providers-config',
        pluginConfig: {
          trustedOrigins: [TEST_ORIGIN],
          providers: [
            {
              provider: FIXTURE_PACKAGE,
              options: {
                clientId: 'config-client',
                clientSecret: CLIENT_SECRET,
                issuer: oidc.issuer,
              },
            },
          ],
        },
        seed: { adminUsers: [SUPER_ADMIN] },
      });

      rqAdmin = await createAdminClient(ctx.server, SUPER_ADMIN);
    });

    afterAll(async () => {
      await stopAllServers();
      await oidc.stop();
    });

    it('lists the provider as source config, and refuses to update or delete it', async () => {
      const listed = await rqAdmin.get(PROVIDERS);

      expect(
        listed.body.data.find((provider: { id: string }) => provider.id === 'fixture-idp')
      ).toMatchObject({
        source: 'config',
        enabled: true,
        status: 'ready',
      });
      expect(JSON.stringify(listed.body)).not.toContain(CLIENT_SECRET);

      const update = await rqAdmin.put(`${PROVIDERS}/fixture-idp`, {
        body: { clientId: 'other' },
      });
      const remove = await rqAdmin.delete(`${PROVIDERS}/fixture-idp`);

      for (const res of [update, remove]) {
        expect(res.status).toBe(400);
        expect(res.body.error.message).toContain('config/plugins.ts');
      }
    });
  });
});
