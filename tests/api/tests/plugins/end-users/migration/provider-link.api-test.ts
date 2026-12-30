/**
 * Users who signed up under Users & Permissions with a provider that never says an address is
 * verified (Facebook, VK and others) have no account row after the move: Users & Permissions never
 * stored the provider's account id, and Better Auth links such a provider to an existing account
 * only when it is trusted. The migration records a pending link instead, which their first sign-in
 * with that provider spends, once, while the compatibility mode is on.
 *
 * Over the whole stack. Facebook is Better Auth's own provider, with the Graph API it calls answered
 * by the server (a script that replaces its `fetch`); Keycloak is a generic OpenID Connect provider,
 * against a fake issuer. The sign-ins go through `/api/connect/:provider`, as a front end written
 * for Users & Permissions does.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queryDb, runInServer, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  SUPER_ADMIN,
  type Client,
  type Response,
} from '../../../helpers';
import { cookiesOf } from '../utils/cookies';
import { seedUpUser } from '../utils/end-users-fixtures';
import { startFakeOidc, type FakeOidc, type FakeOidcUser } from '../utils/fake-oidc';
import { dbOf, migrate, migrateFails, migrationRecord } from '../utils/migration-app';
import {
  setupUsersPermissionsProject,
  type FixtureUser,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

const USER_UID = 'plugin::end-users.user';
const ACCOUNT_UID = 'plugin::end-users.account';
const SESSION_UID = 'plugin::end-users.session';
const PROVIDERS = '/end-users/providers';
const SCRIPT = 'provider-link';
// Built at run time: no secret-shaped literal in the source
const CLIENT_SECRET = ['fake', 'client', 'secret', 'value'].join('-');
const FACEBOOK_APP = 'facebook-app-id';
const PENDING = 'migrated-provider-link:%';

/**
 * Who signed up with Facebook under Users & Permissions. Erin and frank are confirmed; dave was
 * blocked and bob never confirmed his address. Alice used Keycloak, carol stays a GitHub user.
 */
const FACEBOOK_USERS: FixtureUser[] = ['erin', 'frank', 'dave', 'bob'];

const hasSession = (res: Response) => /strapi\.session_token=[^;]/.test(cookiesOf(res));

/** What the connect callback sends the front end when the sign-in failed, or `null` */
const errorOf = (res: Response): string | null => {
  const url = new URL(res.headers.get('location') as string);

  return url.searchParams.get('error_description') ?? url.searchParams.get('error');
};

describe('migration from users-permissions: provider users are linked on their first sign-in', () => {
  let ctx: UsersPermissionsProjectApp;
  let oidc: FakeOidc;
  let rq: Client;
  let rqAdmin: Client;

  const documentIdOf = (key: FixtureUser) => ctx.project.users[key].documentId;

  const count = (uid: string, where: Record<string, unknown>) =>
    queryDb(ctx.server, uid as never, 'count', { where }) as Promise<number>;

  const accountsOf = (key: FixtureUser) => count(ACCOUNT_UID, { userId: documentIdOf(key) });

  const sessionsOf = (key: FixtureUser) => count(SESSION_UID, { userId: documentIdOf(key) });

  /** The pending links the database holds, for one user or for all of them */
  const pendingLinks = (key?: FixtureUser) =>
    dbOf(ctx).count('eu_verifications', {
      whereLike: { identifier: PENDING },
      ...(key ? { where: { value: documentIdOf(key) } } : {}),
    });

  /** The Graph API answers for these profiles while `fn` runs, and goes back to the real one after */
  const withGraphApi = async <T>(
    action: 'setGraphApi' | 'setGraphApiForMany',
    args: Record<string, unknown>,
    fn: () => Promise<T>
  ): Promise<T> => {
    await runInServer(ctx.server, SCRIPT, action, { appId: FACEBOOK_APP, ...args });

    try {
      return await fn();
    } finally {
      await runInServer(ctx.server, SCRIPT, 'clearGraphApi');
    }
  };

  /** The callback URL of a started sign-in, with the code Facebook would have sent back */
  const callbackOf = (start: Response, code: string) => {
    const authorize = new URL(start.headers.get('location') as string);
    const back = new URL(authorize.searchParams.get('redirect_uri') as string);

    back.searchParams.set('code', code);
    back.searchParams.set('state', authorize.searchParams.get('state') as string);

    return `${back.pathname}${back.search}`;
  };

  /**
   * A browser signing in with Facebook through `/api/connect/facebook`, to the response of the
   * connect callback. Facebook's own pages are skipped: the browser comes back with a code at once.
   */
  const signInWithFacebook = async (profile: Record<string, unknown>) => {
    const start = await rq.get('/api/connect/facebook');

    expect(start.status).toBe(302);

    return withGraphApi('setGraphApi', { profile }, () =>
      rq.get(callbackOf(start, 'facebook-code'), { headers: { cookie: cookiesOf(start) } })
    );
  };

  /**
   * Several browsers signing in with Facebook at once, one per profile, each with a code and an
   * access token of its own so the Graph API's answers tell them apart. The callbacks are sent
   * together.
   */
  const signInsWithFacebook = async (profiles: Array<Record<string, unknown>>) => {
    const starts = await Promise.all(profiles.map(() => rq.get('/api/connect/facebook')));

    return withGraphApi('setGraphApiForMany', { profiles }, () =>
      Promise.all(
        starts.map((start, index) =>
          rq.get(callbackOf(start, `facebook-code-${index}`), {
            headers: { cookie: cookiesOf(start) },
          })
        )
      )
    );
  };

  /** A user of the new engine with a pending link of Facebook for their address, as a migration leaves one */
  const userWithLink = (email: string) =>
    runInServer<string>(ctx.server, SCRIPT, 'createUserWithLink', { email });

  const linksOf = (documentId: string) =>
    dbOf(ctx).count('eu_verifications', {
      whereLike: { identifier: PENDING },
      where: { value: documentId },
    });

  /** The same through the fake issuer that stands in for Keycloak */
  const signInWithKeycloak = async (user: { sub: string; email: string; name: string }) => {
    // No `email_verified`: the claim is not sent at all
    oidc.user = user as FakeOidcUser;

    const start = await rq.get('/api/connect/keycloak');

    expect(start.status).toBe(302);

    const authorize = await fetch(start.headers.get('location') as string, { redirect: 'manual' });
    const back = new URL(authorize.headers.get('location') as string);

    return rq.get(`${back.pathname}${back.search}`, { headers: { cookie: cookiesOf(start) } });
  };

  const expectRefused = (callback: Response) => {
    expect(callback.status).toBe(302);
    expect(errorOf(callback)).toBe('account_not_linked');
    expect(hasSession(callback)).toBe(false);
  };

  const expectSignedIn = (callback: Response) => {
    expect(callback.status).toBe(302);
    expect(errorOf(callback)).toBeNull();
    expect(hasSession(callback)).toBe(true);
  };

  beforeAll(async () => {
    oidc = await startFakeOidc();
    ctx = await setupUsersPermissionsProject({ name: 'end-users-migration-provider-link' });

    // Users & Permissions is the app that is running: the providers go into its table
    await dbOf(ctx).update(
      'up_users',
      { whereIn: { id: FACEBOOK_USERS.map((key) => ctx.project.users[key].id) } },
      { provider: 'facebook' }
    );
    await dbOf(ctx).update(
      'up_users',
      { where: { id: ctx.project.users.alice.id } },
      { provider: 'keycloak' }
    );

    await migrate(ctx, {
      scripts: [
        path.join(__dirname, 'server', 'provider-link.js'),
        path.join(__dirname, '..', 'utils', 'server', 'end-users-fixtures.js'),
      ],
    });
    rq = createClient(ctx.server);
    rqAdmin = await createAdminClient(ctx.server, SUPER_ADMIN);

    // The providers as an administrator sets them up after the move
    const facebook = await rqAdmin.put(`${PROVIDERS}/facebook`, {
      body: { enabled: true, clientId: FACEBOOK_APP, clientSecret: CLIENT_SECRET },
    });

    expect(facebook.status).toBe(200);
    expect(facebook.body.data).toMatchObject({ status: 'ready', trustForLinking: false });

    const keycloak = await rqAdmin.put(`${PROVIDERS}/keycloak`, {
      body: {
        enabled: true,
        clientId: 'keycloak-client',
        clientSecret: CLIENT_SECRET,
        fields: { issuer: oidc.issuer },
      },
    });

    expect(keycloak.status).toBe(200);
  });

  afterAll(async () => {
    await stopAllServers();
    await oidc?.stop();
  });

  it('records a pending link only for confirmed, unblocked users of a provider that never verifies an address', async () => {
    expect(await pendingLinks('erin')).toBe(1);
    expect(await pendingLinks('frank')).toBe(1);

    // Blocked, unconfirmed, a generic provider, and a provider that says what it verified
    for (const key of ['dave', 'bob', 'alice', 'carol'] as const) {
      expect({ key, links: await pendingLinks(key) }).toEqual({ key, links: 0 });
    }

    expect(await pendingLinks()).toBe(2);

    for (const key of [...FACEBOOK_USERS, 'alice' as const, 'carol' as const]) {
      expect(await accountsOf(key)).toBe(0);
    }

    const { body } = await rqAdmin.get('/end-users/migration');
    const item = body.data.report.items.find(
      (entry: { kind: string }) => entry.kind === 'provider-pending-links'
    );

    expect(item).toMatchObject({ severity: 'info', count: 2, refs: ['facebook'] });
    // Ids and counts, never an address
    expect(JSON.stringify(item)).not.toContain('@');
  });

  it('links Facebook on the first sign-in with the recorded address, though Facebook never says it is verified', async () => {
    // The address in other capitals than the one stored
    const callback = await signInWithFacebook({
      id: 'fb-erin',
      name: 'Erin',
      email: 'Erin@Example.com',
    });

    expectSignedIn(callback);
    expect(
      await count(ACCOUNT_UID, {
        userId: documentIdOf('erin'),
        providerId: 'facebook',
        accountId: 'fb-erin',
      })
    ).toBe(1);
    expect(await sessionsOf('erin')).toBe(1);
    // The link is spent, and the user is the migrated one: no second user with the address
    expect(await pendingLinks('erin')).toBe(0);
    expect(await count(USER_UID, { email: 'erin@example.com' })).toBe(1);

    // From now on Facebook signs her in through the account the link made
    expectSignedIn(
      await signInWithFacebook({ id: 'fb-erin', name: 'Erin', email: 'erin@example.com' })
    );
  });

  it('links once: another Facebook account with that address is refused', async () => {
    expectRefused(
      await signInWithFacebook({ id: 'fb-someone', name: 'Not Erin', email: 'erin@example.com' })
    );
    expect(await count(ACCOUNT_UID, { accountId: 'fb-someone' })).toBe(0);
    expect(await accountsOf('erin')).toBe(1);
  });

  it('never overrules a provider that says the address is not verified', async () => {
    expectRefused(
      await signInWithFacebook({
        id: 'fb-frank',
        name: 'Frank',
        email: 'frank@example.com',
        email_verified: false,
      })
    );
    expect(await accountsOf('frank')).toBe(0);
    // Not spent by a sign-in that did not link
    expect(await pendingLinks('frank')).toBe(1);
  });

  it('refuses an address other than the one recorded', async () => {
    // Frank's address changed after the move; the link holds the one he had then
    await queryDb(ctx.server, USER_UID, 'update', {
      where: { documentId: documentIdOf('frank') },
      data: { email: 'frank.new@example.com' },
    });

    expectRefused(
      await signInWithFacebook({ id: 'fb-frank', name: 'Frank', email: 'frank.new@example.com' })
    );
    expect(await accountsOf('frank')).toBe(0);
    expect(await sessionsOf('frank')).toBe(0);
  });

  it('never spends a link through a generic OpenID Connect provider, or through another provider', async () => {
    // No migration records a link for a generic provider: this one is written by hand
    await runInServer(ctx.server, SCRIPT, 'createPendingLink', {
      provider: 'keycloak',
      email: 'alice@example.com',
      userDocumentId: documentIdOf('alice'),
    });

    expectRefused(
      await signInWithKeycloak({ sub: 'kc-alice', email: 'alice@example.com', name: 'Alice' })
    );
    // Facebook never verifies an address either, but the link is Keycloak's
    expectRefused(
      await signInWithFacebook({ id: 'fb-alice', name: 'Alice', email: 'alice@example.com' })
    );
    expect(await accountsOf('alice')).toBe(0);
    expect(await pendingLinks('alice')).toBe(1);
  });

  it('refuses a user who has no pending link, as before', async () => {
    const email = 'not-migrated@example.com';
    const user = await seedUpUser(ctx.server, { email });

    expectRefused(await signInWithFacebook({ id: 'fb-nm', name: 'NM', email }));
    expect(await count(ACCOUNT_UID, { userId: user.documentId })).toBe(1);
    expect(await count(SESSION_UID, { userId: user.documentId })).toBe(0);
  });

  it('gives no link to a user who was blocked or never confirmed their address, and no session', async () => {
    expectRefused(
      await signInWithFacebook({ id: 'fb-dave', name: 'Dave', email: 'dave@example.com' })
    );
    expectRefused(
      await signInWithFacebook({ id: 'fb-bob', name: 'Bob', email: 'bob@example.com' })
    );

    for (const key of ['dave', 'bob'] as const) {
      expect(await accountsOf(key)).toBe(0);

      expect(await sessionsOf(key)).toBe(0);
    }
  });

  it('links once when two sign-ins with the address arrive at the same time', async () => {
    const documentId = await userWithLink('parallel@example.com');

    const callbacks = await signInsWithFacebook([
      { id: 'fb-parallel-a', name: 'A', email: 'parallel@example.com' },
      { id: 'fb-parallel-b', name: 'B', email: 'parallel@example.com' },
    ]);

    // Exactly one of the two got the link: the other is refused, and no second account is made
    expect(callbacks.filter(hasSession)).toHaveLength(1);
    expect(callbacks.filter((callback) => !hasSession(callback))).toHaveLength(1);
    expect(await count(ACCOUNT_UID, { userId: documentId, providerId: 'facebook' })).toBe(1);
    expect(await linksOf(documentId)).toBe(0);
  });

  it('removes the pending link of a user who gets the provider`s account another way', async () => {
    const email = 'another-way@example.com';
    const documentId = await userWithLink(email);

    expect(await linksOf(documentId)).toBe(1);

    // An administrator trusts Facebook for linking, so the sign-in links without the pending link
    expect(
      (await rqAdmin.put(`${PROVIDERS}/facebook`, { body: { trustForLinking: true } })).status
    ).toBe(200);

    try {
      expectSignedIn(await signInWithFacebook({ id: 'fb-another-way', name: 'Way', email }));
    } finally {
      await rqAdmin.put(`${PROVIDERS}/facebook`, { body: { trustForLinking: false } });
    }

    expect(await count(ACCOUNT_UID, { userId: documentId, providerId: 'facebook' })).toBe(1);
    // The link is gone with the account, so it never outlives its purpose
    expect(await linksOf(documentId)).toBe(0);
  });

  it('drops the pending links on a rollback, and takes a user linked through one back with that provider', async () => {
    expect(await migrateFails(ctx, { migration: { rollback: true } })).toMatch(
      /migration\.rollback/
    );

    // The start that rolled back stopped itself: the database is read with no server on it
    const db = dbOf(ctx);
    const after = {
      pending: await pendingLinks(),
      providers: Object.fromEntries(
        (
          await db.rows({
            table: 'up_users',
            whereIn: {
              id: (['erin', 'frank', 'alice'] as const).map((key) => ctx.project.users[key].id),
            },
            select: ['id', 'provider'],
          })
        ).map((row) => [row.id, row.provider])
      ),
    };

    expect(after.pending).toBe(0);
    // Linked through the pending link: the account is her first, so it names the provider. Frank
    // and alice were never linked and keep the provider they had
    expect(after.providers).toEqual({
      [ctx.project.users.erin.id]: 'facebook',
      [ctx.project.users.frank.id]: 'facebook',
      [ctx.project.users.alice.id]: 'keycloak',
    });
  });

  it('drops the pending links when migration.cleanup runs with compatibility mode off', async () => {
    // A second migration records them again
    await migrate(ctx);
    expect(await pendingLinks()).toBeGreaterThan(0);

    await migrate(ctx, {
      migration: { cleanup: true },
      pluginConfig: { compat: { usersPermissions: false } },
    });

    const record = await migrationRecord(ctx.server);

    expect(record.cleanedUpAt).toEqual(expect.any(String));
    expect(await pendingLinks()).toBe(0);
  });
});
