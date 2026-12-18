/**
 * The HTTP contract of one end user's security, `/end-users/users/:documentId/...`: the sessions, the ban, the two-factor reset, and who may do them. A new file because no
 * admin file here is about a user.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queryDb, seed, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';
import { TEST_ORIGIN, TEST_PASSWORD as PASSWORD, bearer } from '../utils/constants';
import { scaffoldEndUsersFixtures, visibleFields } from '../utils/end-users-fixtures';
import { clearSentEmails, emailsAfter, setupEndUsersApp } from '../utils/setup-end-users-app';
import { totpFromUri } from '../utils/totp';

const USER_UID = 'plugin::end-users.user';
const TWO_FACTOR_UID = 'plugin::end-users.two-factor';
const SESSION_UID = 'plugin::end-users.session';
const READ = 'plugin::content-manager.explorer.read';
const FROM_FRONT_END = { Origin: TEST_ORIGIN };
const AUTHOR_PASSWORD = ['Password', '123'].join('');

const READER = {
  email: 'end-users-security-reader@example.com',
  password: AUTHOR_PASSWORD,
  firstname: 'End users',
  lastname: 'Reader',
  roles: ['end-users-security-reader'],
};

describe('end-users: admin user security API', () => {
  let ctx: TestApp;
  let rqAdmin: Client;
  let rqReader: Client;
  let rq: Client;
  let emails = 0;

  const base = (documentId: string) => `/end-users/users/${documentId}`;

  // The old instances ran under NODE_ENV=test, where Better Auth does not check the origin of a
  // request. These servers run in development, where it does: a sign-in comes from the front end.
  const signIn = (email: string, headers: Record<string, string> = {}) =>
    rq.post('/api/auth/sign-in/email', {
      body: { email, password: PASSWORD },
      headers: { ...FROM_FRONT_END, ...headers },
    });

  const cookieOf = (res: { headers: Headers }) =>
    res.headers
      .getSetCookie()
      .map((line: string) => line.split(';')[0])
      .join('; ');

  const signedUp = async () => {
    emails += 1;

    const email = `security-${emails}@example.com`;
    const res = await rq.post('/api/auth/sign-up/email', {
      body: { email, password: PASSWORD, name: 'Test' },
      headers: FROM_FRONT_END,
    });

    expect(res.status).toBe(200);

    return {
      email,
      documentId: res.body.user.id as string,
      token: res.headers.get('set-auth-token') as string,
    };
  };

  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'end-users-admin-user-security',
      pluginConfig: { trustedOrigins: [TEST_ORIGIN] },
      seed: { adminUsers: [SUPER_ADMIN] },
      scaffold: scaffoldEndUsersFixtures,
    });
    rq = createClient(ctx.server);
    rqAdmin = await createAdminClient(ctx.server, SUPER_ADMIN);

    // An admin who may read end users in the Content Manager, and nothing more
    await seed(ctx.server, {
      adminRoles: [
        {
          name: 'end-users-security-reader',
          code: 'end-users-security-reader',
          permissions: [
            // Every field a permission can name: the security of a user is refused to an admin who
            // may read only some of them
            {
              action: READ,
              subject: USER_UID,
              properties: { fields: await visibleFields(ctx.server, USER_UID) },
            },
          ],
        },
      ],
      adminUsers: [READER],
    });
    rqReader = await createAdminClient(ctx.server, READER);
  });

  afterAll(stopAllServers);

  it('lists the sessions without their token, and revokes one', async () => {
    const { email, documentId } = await signedUp();

    await signIn(email);
    await signIn(email);

    const listed = await rqAdmin.get(`${base(documentId)}/security`);

    expect(listed.status).toBe(200);
    expect(listed.body.data.sessions.length).toBeGreaterThanOrEqual(2);
    expect(listed.body.data.accounts).toEqual([
      expect.objectContaining({ providerId: 'credential' }),
    ]);
    expect(listed.body.data.status.banned).toBe(false);

    for (const session of listed.body.data.sessions) {
      expect(Object.keys(session).sort()).toEqual(
        ['createdAt', 'expiresAt', 'id', 'ipAddress', 'userAgent'].sort()
      );
    }

    const [first] = listed.body.data.sessions;
    const revoked = await rqAdmin.delete(`${base(documentId)}/sessions/${first.id}`);

    expect(revoked.status).toBe(200);

    const after = await rqAdmin.get(`${base(documentId)}/security`);

    expect(after.body.data.sessions.map(({ id }: { id: string }) => id)).not.toContain(first.id);
    expect(after.body.data.sessions).toHaveLength(listed.body.data.sessions.length - 1);

    // A session id that is not the user's is not found
    expect((await rqAdmin.delete(`${base(documentId)}/sessions/${first.id}`)).status).toBe(404);
  });

  it('a ban refuses the next Content API call with USER_BANNED and drops the sessions; unban lets the user back in', async () => {
    const { email, documentId, token } = await signedUp();

    expect((await rq.get('/api/users/me', { headers: bearer(token) })).status).toBe(200);

    const banned = await rqAdmin.post(`${base(documentId)}/ban`, { body: { reason: 'spam' } });

    expect(banned.status).toBe(200);

    const refused = await rq.get('/api/users/me', { headers: bearer(token) });

    // The ban ends the sessions in the same transaction, so the token no longer names one: a 401
    // (the Content API strategy answers 403 USER_BANNED only for a session that outlived a ban)
    expect(refused.status).toBe(401);

    const security = await rqAdmin.get(`${base(documentId)}/security`);

    expect(security.body.data.sessions).toEqual([]);
    expect(security.body.data.status).toMatchObject({ banned: true, banReason: 'spam' });

    expect((await signIn(email)).status).toBe(403);

    expect((await rqAdmin.post(`${base(documentId)}/unban`)).status).toBe(200);
    expect((await signIn(email)).status).toBe(200);
  });

  it('a ban with an end date refuses sign-in until the date, and lets the user back in after it', async () => {
    const { email, documentId } = await signedUp();
    const until = new Date(Date.now() + 60 * 60 * 1000);

    const banned = await rqAdmin.post(`${base(documentId)}/ban`, {
      body: { reason: 'cooling off', expiresAt: until.toISOString() },
    });

    expect(banned.status).toBe(200);

    const security = await rqAdmin.get(`${base(documentId)}/security`);

    expect(security.body.data.status).toMatchObject({ banned: true, banReason: 'cooling off' });
    // To the second: a database may keep a date to less than a millisecond
    expect(Math.floor(new Date(security.body.data.status.banExpires).getTime() / 1000)).toBe(
      Math.floor(until.getTime() / 1000)
    );
    expect((await signIn(email)).status).toBe(403);

    // Time passing is the date going by: the ban is for the engine to lift, not for an admin
    await queryDb(ctx.server, USER_UID, 'update', {
      where: { documentId },
      data: { banExpires: new Date(Date.now() - 1000).toISOString() },
    });

    expect((await signIn(email)).status).toBe(200);
  });

  it('refuses a ban whose end date is not in the future, and bans nobody', async () => {
    const { email, documentId } = await signedUp();

    for (const expiresAt of [new Date(Date.now() - 60_000).toISOString(), 'not a date', 12345]) {
      const res = await rqAdmin.post(`${base(documentId)}/ban`, { body: { expiresAt } });

      expect({ expiresAt, status: res.status }).toEqual({ expiresAt, status: 400 });
    }

    expect((await rqAdmin.get(`${base(documentId)}/security`)).body.data.status.banned).toBe(false);
    expect((await signIn(email)).status).toBe(200);
  });

  it('sends the user one password reset email, and one verification email', async () => {
    const { email, documentId } = await signedUp();

    await clearSentEmails(ctx.server);

    expect((await rqAdmin.post(`${base(documentId)}/send-password-reset`)).status).toBe(200);
    // The user signed up with confirmation off, so their address is not confirmed
    expect((await rqAdmin.post(`${base(documentId)}/send-verification`)).status).toBe(200);

    // Both have landed before anything is counted, so a duplicate of the first would show
    const sent = await emailsAfter(ctx.server, 2);

    expect(sent.map(({ to }) => to)).toEqual([email, email]);
    expect(sent[0].text).toContain('/reset-password/');
    expect(sent[1].text).toContain('/verify-email');
    expect(sent[0].subject).not.toBe(sent[1].subject);
  });

  it('refuses to send a banned user a password reset, sends nothing, and sends one once they are unbanned', async () => {
    const { email, documentId } = await signedUp();

    expect((await rqAdmin.post(`${base(documentId)}/ban`, { body: {} })).status).toBe(200);
    await clearSentEmails(ctx.server);

    const refused = await rqAdmin.post(`${base(documentId)}/send-password-reset`);

    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toBe(
      'This user is banned. Unban them before sending a password reset.'
    );

    expect((await rqAdmin.post(`${base(documentId)}/unban`)).status).toBe(200);
    expect((await rqAdmin.post(`${base(documentId)}/send-password-reset`)).status).toBe(200);

    // The one mail is the one after the unban: the refused request sent none
    expect((await emailsAfter(ctx.server, 1)).map(({ to }) => to)).toEqual([email]);
  });

  it('signs the user out everywhere, and the tokens stop naming a session', async () => {
    const { email, documentId, token } = await signedUp();
    const other = (await signIn(email)).headers.get('set-auth-token') as string;

    expect(await queryDb(ctx.server, SESSION_UID, 'count', { where: { userId: documentId } })).toBe(
      2
    );

    expect((await rqAdmin.delete(`${base(documentId)}/sessions`)).status).toBe(200);

    expect(await queryDb(ctx.server, SESSION_UID, 'count', { where: { userId: documentId } })).toBe(
      0
    );
    expect((await rq.get('/api/users/me', { headers: bearer(token) })).status).toBe(401);
    expect((await rq.get('/api/users/me', { headers: bearer(other) })).status).toBe(401);
    expect((await signIn(email)).status).toBe(200);
  });

  it('a reset turns two-factor off and clears the record; a backup code signs in once', async () => {
    const { email, documentId } = await signedUp();
    const cookie = cookieOf(await signIn(email));
    const enabled = await rq.post('/api/auth/two-factor/enable', {
      body: { password: PASSWORD },
      headers: { cookie, ...FROM_FRONT_END },
    });

    expect(enabled.status).toBe(200);
    expect(
      (
        await rq.post('/api/auth/two-factor/verify-totp', {
          body: { code: totpFromUri(enabled.body.totpURI) },
          headers: { cookie, ...FROM_FRONT_END },
        })
      ).status
    ).toBe(200);

    const [backupCode] = enabled.body.backupCodes as string[];
    const viaBackupCode = async () => {
      const twoFactorCookie = cookieOf(await signIn(email));

      return rq.post('/api/auth/two-factor/verify-backup-code', {
        body: { code: backupCode },
        headers: { cookie: twoFactorCookie, ...FROM_FRONT_END },
      });
    };

    expect((await viaBackupCode()).status).toBe(200);
    expect((await viaBackupCode()).status).not.toBe(200);

    expect((await rqAdmin.get(`${base(documentId)}/security`)).body.data.twoFactor).toBe(true);

    expect((await rqAdmin.post(`${base(documentId)}/two-factor/reset`)).status).toBe(200);

    const reset = await rqAdmin.get(`${base(documentId)}/security`);

    expect(reset.body.data.twoFactor).toBe(false);
    expect(
      await queryDb(ctx.server, TWO_FACTOR_UID, 'count', { where: { userId: documentId } })
    ).toBe(0);

    // No second factor to ask for any more
    const signedIn = await signIn(email);

    expect(signedIn.status).toBe(200);
    expect(signedIn.body.twoFactorRedirect).toBeUndefined();
  });

  it('refuses unlinking the last account', async () => {
    const { documentId } = await signedUp();
    const { accounts } = (await rqAdmin.get(`${base(documentId)}/security`)).body.data;

    const res = await rqAdmin.delete(`${base(documentId)}/accounts/${accounts[0].id}`);

    expect(res.status).toBe(400);
  });

  it('answers the effective permissions in the shape of permissions/me', async () => {
    const { documentId } = await signedUp();
    const res = await rqAdmin.get(`${base(documentId)}/effective-permissions`);

    expect(res.status).toBe(200);
    expect(res.body.data.roles).toEqual([expect.objectContaining({ type: 'authenticated' })]);
    expect(res.body.data).toEqual(
      expect.objectContaining({ routes: expect.any(Array), subjects: expect.any(Object) })
    );
  });

  it('an admin with explorer.read but not explorer.update reads, and is refused every change with 403', async () => {
    const { documentId } = await signedUp();

    expect((await rqReader.get(`${base(documentId)}/security`)).status).toBe(200);

    for (const [method, path] of [
      ['post', '/ban'],
      ['post', '/unban'],
      ['post', '/unlock'],
      ['post', '/two-factor/reset'],
      ['post', '/send-password-reset'],
      ['delete', '/sessions'],
    ] as const) {
      expect((await rqReader[method](`${base(documentId)}${path}`)).status).toBe(403);
    }

    // And the user was not banned by any of it
    expect((await rqAdmin.get(`${base(documentId)}/security`)).body.data.status.banned).toBe(false);
  });

  it('an admin with explorer.update on every field but without security.manage is refused every change with 403', async () => {
    const { documentId } = await signedUp();
    const fields = await visibleFields(ctx.server, USER_UID);
    const editor = {
      email: 'end-users-security-editor@example.com',
      password: AUTHOR_PASSWORD,
      firstname: 'End users',
      lastname: 'Editor',
      roles: ['end-users-security-editor'],
    };

    await seed(ctx.server, {
      adminRoles: [
        {
          name: 'end-users-security-editor',
          code: 'end-users-security-editor',
          permissions: [READ, 'plugin::content-manager.explorer.update'].map((action) => ({
            action,
            subject: USER_UID,
            properties: { fields },
          })),
        },
      ],
      adminUsers: [editor],
    });

    const rqEditor = await createAdminClient(ctx.server, editor);

    // Reading the panel needs only the Content Manager's read
    expect((await rqEditor.get(`${base(documentId)}/security`)).status).toBe(200);

    for (const [method, path] of [
      ['post', '/ban'],
      ['post', '/two-factor/reset'],
      ['post', '/send-password-reset'],
      ['delete', '/sessions'],
    ] as const) {
      expect((await rqEditor[method](`${base(documentId)}${path}`)).status).toBe(403);
    }

    expect((await rqAdmin.get(`${base(documentId)}/security`)).body.data.status.banned).toBe(false);
  });

  it('answers 404 for a user that does not exist', async () => {
    expect((await rqAdmin.get(`${base('nope')}/security`)).status).toBe(404);
  });
});
