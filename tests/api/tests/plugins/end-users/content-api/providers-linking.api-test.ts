/**
 * Sign-in providers, over the whole stack, the second half: who a provider may sign in as, and
 * what it writes on sign-in. The configuration cases are in `providers-admin.api-test.ts`; each
 * `describe` here has an app of its own, with the fake OpenID Connect issuer started before it
 * and stopped after it.
 */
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
import { TEST_ORIGIN, PROFILE_UID } from '../utils/constants';
import { cookiesOf } from '../utils/cookies';
import { scaffoldEndUsersFixtures, seedUpUser } from '../utils/end-users-fixtures';
import { startFakeOidc, type FakeOidc } from '../utils/fake-oidc';
import { setupEndUsersApp } from '../utils/setup-end-users-app';

const PROVIDERS = '/end-users/providers';
const FROM_FRONT_END = { Origin: TEST_ORIGIN };
// Built at run time: a literal secret-shaped string trips secret scanning
const CLIENT_SECRET = ['fake-client', 'secret', 'value'].join('-');
const USER_UID = 'plugin::end-users.user';
const ACCOUNT_UID = 'plugin::end-users.account';
const SESSION_UID = 'plugin::end-users.session';

describe('end-users: sign-in providers', () => {
  describe('who a provider may sign in as', () => {
    let ctx: TestApp;
    let oidc: FakeOidc;
    let rq: Client;
    let rqAdmin: Client;

    const signInThrough = async (provider: string) => {
      const start = await rq.post('/api/auth/sign-in/social', {
        body: { provider, callbackURL: `${TEST_ORIGIN}/done`, disableRedirect: true },
        headers: FROM_FRONT_END,
      });

      expect(start.status).toBe(200);

      const authorize = await fetch(start.body.url, { redirect: 'manual' });
      const back = new URL(authorize.headers.get('location') as string);

      return rq.get(`${back.pathname}${back.search}`, {
        headers: { cookie: cookiesOf(start) },
      });
    };

    const count = (uid: `plugin::${string}.${string}`, where: Record<string, unknown> = {}) =>
      queryDb<number>(ctx.server, uid, 'count', { where });

    const userByEmail = (email: string) =>
      documents<{ documentId: string; emailVerified: boolean }>(ctx.server, USER_UID, 'findFirst', {
        filters: { email },
      });

    /** A user with a password who has confirmed their address, the one a provider could be taken for */
    const existingUser = (
      email: string,
      overrides: { confirmed?: boolean; blocked?: boolean; banReason?: string } = {}
    ) => seedUpUser(ctx.server, { email, ...overrides });

    const setTrust = (trustForLinking: boolean) =>
      rqAdmin.put(`${PROVIDERS}/fake-idp`, { body: { trustForLinking } });

    /** The redirect of a refused callback names the error, and no session cookie came with it */
    const expectRefused = (callback: Response, error = 'account_not_linked') => {
      expect(callback.status).toBe(302);
      expect(new URL(callback.headers.get('location') as string).searchParams.get('error')).toBe(
        error
      );
      expect(cookiesOf(callback)).not.toMatch(/strapi\.session_token=[^;]/);
    };

    beforeAll(async () => {
      oidc = await startFakeOidc();
      ctx = await setupEndUsersApp({
        name: 'end-users-providers-linking',
        pluginConfig: { trustedOrigins: [TEST_ORIGIN] },
        seed: { adminUsers: [SUPER_ADMIN] },
        scaffold: scaffoldEndUsersFixtures,
      });
      rq = createClient(ctx.server);
      rqAdmin = await createAdminClient(ctx.server, SUPER_ADMIN);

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
    });

    afterAll(async () => {
      await stopAllServers();
      await oidc.stop();
    });

    it('does not link a provider that says the address is unverified to an existing account', async () => {
      const email = 'victim@example.com';
      const victim = await existingUser(email);

      await setTrust(false);
      oidc.user = {
        sub: 'attacker-subject-1',
        email,
        name: 'Attacker',
        email_verified: false,
      };

      const callback = await signInThrough('fake-idp');

      expectRefused(callback);
      expect(await count(SESSION_UID, { userId: victim.documentId })).toBe(0);
      // Nothing about the victim moved: one account, still the password, no row for the provider
      expect(await count(ACCOUNT_UID, { userId: victim.documentId })).toBe(1);
      expect(
        await count(ACCOUNT_UID, {
          providerId: 'fake-idp',
          accountId: 'attacker-subject-1',
        })
      ).toBe(0);
      expect(await count(USER_UID, { email })).toBe(1);
    });

    it('links an unverified provider address to an existing verified account only when the provider is trusted', async () => {
      const email = 'trusted-link@example.com';
      const existing = await existingUser(email);

      oidc.user = { sub: 'trusted-subject-1', email, name: 'Trusted', email_verified: false };

      expect((await setTrust(true)).status).toBe(200);

      const callback = await signInThrough('fake-idp');

      expect(callback.status).toBe(302);
      expect(cookiesOf(callback)).toContain('strapi.session_token=');
      expect(await count(USER_UID, { email })).toBe(1);
      expect(
        await count(ACCOUNT_UID, {
          userId: existing.documentId,
          providerId: 'fake-idp',
          accountId: 'trusted-subject-1',
        })
      ).toBe(1);

      // Trust does not reach an account whose own address was never confirmed
      const unconfirmed = await existingUser('unconfirmed@example.com', { confirmed: false });

      oidc.user = {
        sub: 'trusted-subject-2',
        email: 'unconfirmed@example.com',
        name: 'Trusted',
        email_verified: true,
      };

      expectRefused(await signInThrough('fake-idp'));
      expect(await count(ACCOUNT_UID, { userId: unconfirmed.documentId })).toBe(1);
    });

    it('links a verified provider address to an existing verified account without the trust flag', async () => {
      const email = 'verified-link@example.com';
      const existing = await existingUser(email);

      await setTrust(false);
      oidc.user = { sub: 'verified-subject-1', email, name: 'Verified', email_verified: true };

      const callback = await signInThrough('fake-idp');

      expect(callback.status).toBe(302);
      expect(cookiesOf(callback)).toContain('strapi.session_token=');
      expect(
        await count(ACCOUNT_UID, {
          userId: existing.documentId,
          providerId: 'fake-idp',
        })
      ).toBe(1);
    });

    it('treats a provider that never sends email_verified as unverified: a new user is made unverified, an existing address is refused', async () => {
      await setTrust(false);

      const fresh = { sub: 'silent-subject-1', email: 'silent-new@example.com', name: 'Silent' };

      oidc.user = fresh as never;

      const created = await signInThrough('fake-idp');

      expect(created.status).toBe(302);
      expect(cookiesOf(created)).toContain('strapi.session_token=');
      expect(await userByEmail('silent-new@example.com')).toMatchObject({ emailVerified: false });

      const email = 'silent-existing@example.com';
      const existing = await existingUser(email);

      oidc.user = { sub: 'silent-subject-2', email, name: 'Silent' } as never;

      expectRefused(await signInThrough('fake-idp'));
      expect(await count(SESSION_UID, { userId: existing.documentId })).toBe(0);
      expect(await count(ACCOUNT_UID, { userId: existing.documentId })).toBe(1);
    });

    it('creates no session for a banned user, whether the provider is already linked or links by a verified address', async () => {
      await setTrust(false);

      // Already linked: sign in once, then ban
      oidc.user = {
        sub: 'banned-subject-1',
        email: 'banned-linked@example.com',
        name: 'Banned',
        email_verified: true,
      };
      expect((await signInThrough('fake-idp')).status).toBe(302);

      const linked = await userByEmail('banned-linked@example.com');

      await documents(ctx.server, USER_UID, 'update', {
        documentId: linked.documentId,
        data: { banned: true, banReason: 'spam' },
      });

      expectRefused(await signInThrough('fake-idp'), 'BANNED_USER');
      expect(await count(SESSION_UID, { userId: linked.documentId })).toBe(0);

      // Not linked yet: the address is verified, so it would link, but the user is banned
      const email = 'banned-implicit@example.com';
      const banned = await existingUser(email, { blocked: true, banReason: 'spam' });

      oidc.user = { sub: 'banned-subject-2', email, name: 'Banned', email_verified: true };

      expectRefused(await signInThrough('fake-idp'), 'BANNED_USER');
      expect(await count(SESSION_UID, { userId: banned.documentId })).toBe(0);
    });
  });

  describe('what a provider writes on sign-in', () => {
    let ctx: TestApp;
    let oidc: FakeOidc;
    let rq: Client;
    let rqAdmin: Client;

    const signInThrough = async (provider: string) => {
      const start = await rq.post('/api/auth/sign-in/social', {
        body: { provider, callbackURL: `${TEST_ORIGIN}/done`, disableRedirect: true },
        headers: FROM_FRONT_END,
      });

      expect(start.status).toBe(200);

      const authorize = await fetch(start.body.url, { redirect: 'manual' });
      const back = new URL(authorize.headers.get('location') as string);

      return rq.get(`${back.pathname}${back.search}`, {
        headers: { cookie: cookiesOf(start) },
      });
    };

    const count = (uid: `plugin::${string}.${string}`, where: Record<string, unknown> = {}) =>
      queryDb<number>(ctx.server, uid, 'count', { where });

    const profileOf = (email: string) =>
      documents(ctx.server, PROFILE_UID, 'findFirst', { filters: { user: { email } } });

    const save = (body: Record<string, unknown>) => rqAdmin.put(`${PROVIDERS}/fake-idp`, { body });

    beforeAll(async () => {
      oidc = await startFakeOidc();
      ctx = await setupEndUsersApp({
        name: 'end-users-providers-mapping',
        pluginConfig: { trustedOrigins: [TEST_ORIGIN] },
        // The profile has a `department` field, the way a project adds one in the Content-Type Builder
        profileAttributes: { department: { type: 'string', maxLength: 20 } },
        seed: { adminUsers: [SUPER_ADMIN] },
      });
      rq = createClient(ctx.server);
      rqAdmin = await createAdminClient(ctx.server, SUPER_ADMIN);

      const created = await rqAdmin.post(PROVIDERS, {
        body: {
          id: 'fake-idp',
          name: 'Fake IdP',
          discoveryUrl: oidc.discoveryUrl,
          clientId: 'fake-client',
          clientSecret: CLIENT_SECRET,
          updateUserOnSignIn: true,
          profileMapping: [{ attribute: 'department', claim: 'department', when: 'sign-up' }],
        },
      });

      expect(created.status).toBe(200);
      expect(created.body.data).toMatchObject({
        updateUserOnSignIn: true,
        profileMapping: [{ attribute: 'department', claim: 'department', when: 'sign-up' }],
      });
    });

    afterAll(async () => {
      await stopAllServers();
      await oidc.stop();
    });

    it('writes a claim mapped on sign-up to the profile, and never moves the email afterwards', async () => {
      oidc.user = {
        sub: 'fake-subject-10',
        email: 'mapped@example.com',
        name: 'Mapped User',
        email_verified: true,
        department: 'Research',
      };

      expect((await signInThrough('fake-idp')).status).toBe(302);
      expect(await profileOf('mapped@example.com')).toMatchObject({ department: 'Research' });

      // The provider now sends another address, another name and another department
      oidc.user = {
        ...oidc.user,
        email: 'moved@example.com',
        name: 'Renamed User',
        department: 'Operations',
      };

      expect((await signInThrough('fake-idp')).status).toBe(302);

      const user = await documents(ctx.server, USER_UID, 'findFirst', {
        filters: { email: 'mapped@example.com' },
      });

      // The name follows (the toggle is on), the email does not, and a sign-up mapping runs once
      expect(user).toMatchObject({ email: 'mapped@example.com', name: 'Renamed User' });
      expect(await count(USER_UID, { email: 'moved@example.com' })).toBe(0);
      expect(await profileOf('mapped@example.com')).toMatchObject({ department: 'Research' });
    });

    it('writes an every-sign-in mapping at each sign-in', async () => {
      const saved = await save({
        profileMapping: [{ attribute: 'department', claim: 'department', when: 'every-sign-in' }],
      });

      expect(saved.status).toBe(200);

      oidc.user = { ...oidc.user, department: 'Support' };

      expect((await signInThrough('fake-idp')).status).toBe(302);
      expect(await profileOf('mapped@example.com')).toMatchObject({ department: 'Support' });
    });

    it('refuses a mapping to the user relation or to a field that does not exist, naming the row', async () => {
      for (const attribute of ['user', 'nothing']) {
        const refused = await save({
          profileMapping: [{ attribute, claim: 'department', when: 'sign-up' }],
        });

        expect(refused.status).toBe(400);
        expect(JSON.stringify(refused.body)).toContain('profileMapping[0]');
      }
    });

    it('skips a claim the profile refuses, and the user signs in', async () => {
      oidc.user = { ...oidc.user, department: 'A department name that is far too long' };

      const callback = await signInThrough('fake-idp');

      expect(callback.status).toBe(302);
      expect(cookiesOf(callback)).toContain('strapi.session_token=');
      expect(await profileOf('mapped@example.com')).toMatchObject({ department: 'Support' });
    });
  });
});
