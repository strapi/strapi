/**
 * What the Content API does for an end user, over REST, first the strategy: who it says the caller
 * is (a Bearer token or the session cookie), what it refuses before any rule of a role is looked
 * at (a revoked or expired session, a banned user, an unverified email, a missing second factor,
 * an origin that is not trusted), and that API tokens go on working ahead of it. The rules of a
 * role on content are in the other `permissions-*` files of this folder.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient, type TestApp } from '../../../helpers';
import { bearer, TEST_ORIGIN, TEST_PASSWORD, USER_UID } from '../utils/constants';
import {
  applyDiff,
  createRole,
  findForRoles,
  permissionsKit,
  revokeSessions,
  ROLE_UID,
  serverOrigin,
  SESSION_UID,
  setupPermissionsApp,
} from '../utils/content-api-permissions';
import { cookieOf } from '../utils/content-api-request';
import { setRolePermissions, setSettings } from '../utils/end-users-fixtures';
import { NOTE_UID } from '../utils/fixtures';
import { row } from '../utils/permissions';

const FOREIGN = 'https://evil.example.com';
const DAY = 24 * 60 * 60 * 1000;

let ctx: TestApp;

const { rq, data, reset } = permissionsKit(() => ctx.server);

const as = (token: string) => createContentAPIClient(ctx.server, { token });

describe('end-users: the Content API rules, over REST', () => {
  beforeAll(async () => {
    ctx = await setupPermissionsApp({
      name: 'permissions-strategy',
      // A full-access token and a custom one that holds `find` only
      seed: {
        apiTokens: [
          { name: 'end-users-permissions-test-full', type: 'full-access' },
          {
            name: 'end-users-permissions-test-find',
            type: 'custom',
            permissions: ['api::note.note.find'],
          },
        ],
      },
    });
  });

  afterAll(stopAllServers);

  describe('the strategy', () => {
    let authenticatedRoleId: string;
    let noteId: string;
    let emails = 0;

    const FIND = 'api::note.note.find';

    /** Public holds `publicActions` and Authenticated `authenticatedActions` (find, by default) */
    const setRoles = async (publicActions: string[] = [], authenticatedActions = [FIND]) => {
      await setRolePermissions(
        ctx.server,
        'public',
        publicActions.map((action) => row(action))
      );
      await setRolePermissions(
        ctx.server,
        'authenticated',
        authenticatedActions.map((action) => row(action))
      );
    };

    const allow = (roleDocumentId: string, ...actions: string[]) =>
      applyDiff(ctx.server, roleDocumentId, {
        create: actions.map((action) => row(action)),
        update: [],
        delete: [],
      });

    const roleIdOf = async (type: string) =>
      (await data.db.query(ROLE_UID).findOne({ where: { type } })).documentId as string;

    /** A user who signed up: their document id and what they would send to be recognized */
    const signUp = async () => {
      emails += 1;

      const res = await rq.post('/api/auth/sign-up/email', {
        body: {
          email: `strategy-${emails}@example.com`,
          password: TEST_PASSWORD,
          name: 'Strategy',
        },
        headers: { Origin: TEST_ORIGIN },
      });

      expect(res.statusCode).toBe(200);

      return {
        documentId: res.body.user.id as string,
        email: res.body.user.email as string,
        token: res.headers['set-auth-token'] as string,
        cookie: cookieOf(res, 'strapi.session_token'),
      };
    };

    const giveRoles = (documentId: string, ...roleDocumentIds: string[]) =>
      data.documents(USER_UID).update({
        documentId,
        data: { roles: { set: roleDocumentIds } },
      });

    // Not the Document Service: no middleware that revokes sessions runs, so the request that follows
    // is refused by the strategy's own check and nothing else
    const banUser = (documentId: string, update: Record<string, unknown>) =>
      data.db.query(USER_UID).update({ where: { documentId }, data: update });

    const expireSessionsOf = (documentId: string) =>
      data.db.query(SESSION_UID).updateMany({
        where: { userId: documentId },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

    beforeAll(async () => {
      await reset();

      authenticatedRoleId = await roleIdOf('authenticated');

      // Authenticated may find notes, Public may do nothing
      await setRoles();

      noteId = (await data.documents(NOTE_UID).create({ data: { title: 'first' } })).documentId;
    });

    it('lets a signed-in user call a route their role allows with a Bearer token or the session cookie, and refuses the rest with 403, not 401', async () => {
      const { token, cookie } = await signUp();

      const byToken = await rq.get('/api/notes', { headers: bearer(token) });

      expect(byToken.statusCode).toBe(200);
      expect(byToken.body.data.map((note: { title: string }) => note.title)).toContain('first');
      expect((await rq.get('/api/notes', { headers: { Cookie: cookie } })).statusCode).toBe(200);

      const refused = await rq.get(`/api/notes/${noteId}`, { headers: bearer(token) });

      expect(refused.statusCode).toBe(403);
      expect(refused.body.error.name).toBe('ForbiddenError');
    });

    it('puts the documented user on the context, with the roles they hold and nothing private', async () => {
      const { token, documentId, email } = await signUp();

      const res = await rq.get('/api/end-users-test/whoami', { headers: bearer(token) });

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject({
        strategy: 'end-users',
        isAuthenticated: true,
        credentialsAreTheUser: true,
        canFind: true,
        canFindOne: false,
      });
      expect(res.body.user).toEqual({
        id: expect.any(Number),
        documentId,
        email,
        username: null,
        name: 'Strategy',
        image: null,
        emailVerified: false,
        roles: [{ documentId: authenticatedRoleId, name: 'Authenticated', type: 'authenticated' }],
      });

      for (const key of ['password', 'banned', 'banReason', 'banExpires', 'twoFactorEnabled']) {
        expect(res.body.user).not.toHaveProperty(key);
      }
    });

    it('answers Public with 403, not 401, when it has no permission, lets it do what it was given and no more, and 401 on a route with no scope', async () => {
      expect((await rq.get('/api/notes')).statusCode).toBe(403);
      // Cookies that are not a session are no credentials
      expect(
        (await rq.get('/api/notes', { headers: { Cookie: '_ga=GA1.2.3; theme=dark' } })).statusCode
      ).toBe(403);
      // On a route with no scope there is nobody to allow
      expect((await rq.get('/api/end-users-test/whoami')).statusCode).toBe(401);

      await setRoles([FIND]);

      try {
        expect((await rq.get('/api/notes')).statusCode).toBe(200);
        expect((await rq.get(`/api/notes/${noteId}`)).statusCode).toBe(403);
      } finally {
        await setRoles();
      }

      expect((await rq.get('/api/notes')).statusCode).toBe(403);
    });

    it('answers 401 to credentials that are not good, and never falls back to Public', async () => {
      const { cookie } = await signUp();
      const tokenUser = await signUp();

      // Public may find notes here: if a bad token were read as no token, this would be a 200
      await setRoles([FIND]);

      try {
        expect((await rq.get('/api/notes', { headers: bearer('not-a-token') })).statusCode).toBe(
          401
        );
      } finally {
        await setRoles();
      }

      // A session cookie that names no session
      expect(
        (
          await rq.get('/api/notes', {
            headers: { Cookie: '_ga=GA1.2.3; strapi.session_token=nope' },
          })
        ).statusCode
      ).toBe(401);

      // A bad Bearer token beside a good cookie: the token decides (the cookie alone is let in)
      expect((await rq.get('/api/notes', { headers: { Cookie: cookie } })).statusCode).toBe(200);
      expect(
        (
          await rq.get('/api/notes', {
            headers: { Cookie: cookie, authorization: 'Bearer a.b' },
          })
        ).statusCode
      ).toBe(401);

      // A good token beside a good cookie: the token's user, not the cookie's
      const both = await rq.get('/api/end-users-test/whoami', {
        headers: { Cookie: cookie, ...bearer(tokenUser.token) },
      });

      expect(both.statusCode).toBe(200);
      expect(both.body.user.documentId).toBe(tokenUser.documentId);
    });

    it('ends a session on the very next request when it is revoked, has expired or its user is gone', async () => {
      const revoked = await signUp();

      expect((await rq.get('/api/notes', { headers: bearer(revoked.token) })).statusCode).toBe(200);

      await revokeSessions(ctx.server, revoked.documentId);

      expect((await rq.get('/api/notes', { headers: bearer(revoked.token) })).statusCode).toBe(401);
      expect((await rq.get('/api/notes', { headers: { Cookie: revoked.cookie } })).statusCode).toBe(
        401
      );

      // An expired session, and the cookie it came with is cleared, so the client stops sending it
      const expired = await signUp();
      const other = await signUp();

      await expireSessionsOf(expired.documentId);

      expect((await rq.get('/api/notes', { headers: bearer(expired.token) })).statusCode).toBe(401);

      await expireSessionsOf(other.documentId);

      const res = await rq.get('/api/notes', { headers: { Cookie: other.cookie } });
      const cleared = ((res.headers['set-cookie'] ?? []) as string[]).find((value) =>
        value.startsWith('strapi.session_token=;')
      );

      expect(res.statusCode).toBe(401);
      expect(cleared).toMatch(/Max-Age=0/i);
      expect(res.headers['cache-control']).toContain('no-store');

      // A session whose user was deleted
      const deleted = await signUp();

      await data.db.query(USER_UID).delete({ where: { documentId: deleted.documentId } });

      expect((await rq.get('/api/notes', { headers: bearer(deleted.token) })).statusCode).toBe(401);
    });

    it('unions the permissions of the roles a user holds, lists them all, and follows a change of roles on the next request', async () => {
      const stamp = Date.now();
      // role A: note.find, role B: note.findOne
      const finder = await createRole(ctx.server, {
        name: `Finders ${stamp}`,
        permissions: [row('api::note.note.find')],
      });
      const reader = await createRole(ctx.server, {
        name: `Readers ${stamp}`,
        permissions: [row('api::note.note.findOne')],
      });
      const { token, documentId } = await signUp();

      await giveRoles(documentId, finder.documentId, reader.documentId);

      expect((await rq.get('/api/notes', { headers: bearer(token) })).statusCode).toBe(200);
      expect((await rq.get(`/api/notes/${noteId}`, { headers: bearer(token) })).statusCode).toBe(
        200
      );
      // and nothing that neither of them has
      expect((await rq.delete(`/api/notes/${noteId}`, { headers: bearer(token) })).statusCode).toBe(
        403
      );

      const { user } = (await rq.get('/api/end-users-test/whoami', { headers: bearer(token) }))
        .body;

      expect(user.roles.map((role: Record<string, string>) => role.documentId).sort()).toEqual(
        [finder.documentId, reader.documentId].sort()
      );
      expect(user.roles.every((role: Record<string, string>) => role.type === 'custom')).toBe(true);

      // One of the roles gives only what that role has
      await giveRoles(documentId, reader.documentId);

      expect((await rq.get(`/api/notes/${noteId}`, { headers: bearer(token) })).statusCode).toBe(
        200
      );
      expect((await rq.get('/api/notes', { headers: bearer(token) })).statusCode).toBe(403);

      // And a change of roles shows on the next request
      await giveRoles(documentId, authenticatedRoleId);

      expect((await rq.get(`/api/notes/${noteId}`, { headers: bearer(token) })).statusCode).toBe(
        403
      );

      await giveRoles(documentId, authenticatedRoleId, reader.documentId);

      expect((await rq.get(`/api/notes/${noteId}`, { headers: bearer(token) })).statusCode).toBe(
        200
      );
    });

    it('takes a change to the permissions of a role into account on the next request, though they are kept in memory', async () => {
      const { token } = await signUp();

      // The permissions of the Authenticated role are now in memory
      expect((await rq.get(`/api/notes/${noteId}`, { headers: bearer(token) })).statusCode).toBe(
        403
      );

      await allow(authenticatedRoleId, 'api::note.note.findOne');

      expect((await rq.get(`/api/notes/${noteId}`, { headers: bearer(token) })).statusCode).toBe(
        200
      );

      const stored = await findForRoles(ctx.server, [authenticatedRoleId]);
      const added = stored.find(({ action }) => action === 'api::note.note.findOne');

      await applyDiff(ctx.server, authenticatedRoleId, {
        create: [],
        update: [],
        delete: [added?.documentId as string],
      });

      expect((await rq.get(`/api/notes/${noteId}`, { headers: bearer(token) })).statusCode).toBe(
        403
      );
    });

    it('refuses a banned user on the very next request with USER_BANNED, on a route with no scope and with the cookie too, until the ban is lifted or runs out', async () => {
      const { token, cookie, documentId } = await signUp();

      expect((await rq.get('/api/notes', { headers: bearer(token) })).statusCode).toBe(200);

      await banUser(documentId, { banned: true });

      for (const [path, headers] of [
        ['/api/notes', bearer(token)],
        ['/api/end-users-test/whoami', bearer(token)],
        ['/api/notes', { Cookie: cookie }],
      ] as const) {
        const res = await rq.get(path, { headers });

        // The path rides inside the asserted object, so a failure names the route
        expect({ path, status: res.statusCode, code: res.body.error?.details?.code }).toEqual({
          path,
          status: 403,
          code: 'USER_BANNED',
        });
      }

      await banUser(documentId, { banned: false });
      expect((await rq.get('/api/notes', { headers: bearer(token) })).statusCode).toBe(200);

      await banUser(documentId, { banned: true, banExpires: new Date(Date.now() + DAY) });
      expect((await rq.get('/api/notes', { headers: bearer(token) })).statusCode).toBe(403);

      await banUser(documentId, { banned: true, banExpires: new Date(Date.now() - 1000) });
      expect((await rq.get('/api/notes', { headers: bearer(token) })).statusCode).toBe(200);
    });

    it('refuses an unverified user with EMAIL_NOT_VERIFIED while verification is required, and lets them in once they are verified', async () => {
      // Signed up before verification was required, so they hold a session
      const { token, cookie, documentId } = await signUp();

      await setSettings(ctx.server, { signUp: { requireEmailVerification: true } });

      try {
        for (const headers of [bearer(token), { Cookie: cookie }]) {
          const res = await rq.get('/api/notes', { headers });

          expect(res.statusCode).toBe(403);
          expect(res.body.error.details.code).toBe('EMAIL_NOT_VERIFIED');
        }

        await data.db
          .query(USER_UID)
          .update({ where: { documentId }, data: { emailVerified: true } });

        expect((await rq.get('/api/notes', { headers: bearer(token) })).statusCode).toBe(200);
      } finally {
        await setSettings(ctx.server, { signUp: { requireEmailVerification: false } });
      }
    });

    it('refuses a user who holds a role that requires two-factor and has not enabled it, with TWO_FACTOR_REQUIRED', async () => {
      const guarded = await createRole(ctx.server, {
        name: `Two-factor ${Date.now()}`,
        requireTwoFactor: true,
        permissions: [row('api::note.note.find')],
      });
      const { token, cookie, documentId } = await signUp();

      await giveRoles(documentId, authenticatedRoleId, guarded.documentId);

      for (const headers of [bearer(token), { Cookie: cookie }]) {
        const res = await rq.get('/api/notes', { headers });

        expect(res.statusCode).toBe(403);
        expect(res.body.error.details.code).toBe('TWO_FACTOR_REQUIRED');
      }

      // a route with no scope too: the refusal is the strategy's, not the route's
      const whoami = await rq.get('/api/end-users-test/whoami', { headers: bearer(token) });

      expect(whoami.statusCode).toBe(403);
      expect(whoami.body.error.details.code).toBe('TWO_FACTOR_REQUIRED');

      // Enabled is not enough: a session that did not pass the second factor (a provider, a link, an
      // emailed code made it) is told to sign in again with it
      await data.db
        .query(USER_UID)
        .update({ where: { documentId }, data: { twoFactorEnabled: true } });

      for (const headers of [bearer(token), { Cookie: cookie }]) {
        const skipped = await rq.get('/api/notes', { headers });

        expect(skipped.statusCode).toBe(403);
        expect(skipped.body.error.details.code).toBe('TWO_FACTOR_REQUIRED');
        expect(skipped.body.error.message).toMatch(/sign in again with your second factor/i);
      }

      // Once the session has passed it, as a code at the challenge records, the user is let in
      await data.db
        .query(SESSION_UID)
        .updateMany({ where: { userId: documentId }, data: { twoFactorVerified: true } });

      expect((await rq.get('/api/notes', { headers: bearer(token) })).statusCode).toBe(200);
    });

    it('refuses a write, or a read, made with the session cookie from an origin that is not trusted, and lets the rest through', async () => {
      await setRoles([], [FIND, 'api::note.note.create']);

      try {
        const { cookie, token } = await signUp();
        const createNote = (headers: Record<string, string | undefined>) =>
          rq.post('/api/notes', { headers, body: { data: { title: 'written' } } });

        // From a foreign origin, from a foreign page (the Referer), with neither, and with the Origin null
        for (const headers of [
          { Cookie: cookie, Origin: FOREIGN },
          { Cookie: cookie, Referer: `${FOREIGN}/form` },
          { Cookie: cookie },
          { Cookie: cookie, Origin: 'null' },
        ]) {
          const res = await createNote(headers);

          expect({ headers, status: res.statusCode, code: res.body.error?.details?.code }).toEqual({
            headers,
            status: 403,
            code: 'ORIGIN_NOT_TRUSTED',
          });
        }

        // A trusted origin and the server itself (`server.url`, or the address Strapi derives from host and port)
        const self = await serverOrigin(ctx.server);

        expect((await createNote({ Cookie: cookie, Origin: TEST_ORIGIN })).statusCode).toBe(201);
        expect((await createNote({ Cookie: cookie, Origin: self })).statusCode).toBe(201);
        // A Bearer token is not checked: no other site can make a browser send one
        expect((await createNote({ ...bearer(token), Origin: FOREIGN })).statusCode).toBe(201);

        // A read with the cookie sent by a page of a foreign origin is refused too: what it reads
        // must not reach that page. One with no Origin (a link followed) or a trusted one is not
        const readNotes = (headers: Record<string, string>) => rq.get('/api/notes', { headers });
        const foreignRead = await readNotes({ Cookie: cookie, Origin: FOREIGN });

        expect(foreignRead.statusCode).toBe(403);
        expect(foreignRead.body.error?.details?.code).toBe('ORIGIN_NOT_TRUSTED');
        expect((await readNotes({ Cookie: cookie, Referer: `${FOREIGN}/page` })).statusCode).toBe(
          200
        );
        expect((await readNotes({ Cookie: cookie, Origin: TEST_ORIGIN })).statusCode).toBe(200);
      } finally {
        await setRoles();
      }
    });

    it('extends a session that is due, and sends the fresh cookie to a cookie client only', async () => {
      const expiresAtOf = async (documentId: string) =>
        new Date(
          (await data.db.query(SESSION_UID).findOne({ where: { userId: documentId } })).expiresAt
        ).getTime();
      // Older than the update age (a day), well inside its lifetime (a week)
      const makeDue = (documentId: string) =>
        data.db.query(SESSION_UID).updateMany({
          where: { userId: documentId },
          data: { expiresAt: new Date(Date.now() + 5 * DAY) },
        });

      const fresh = await signUp();

      // Not due: no cookie
      const notDue = await rq.get('/api/notes', { headers: { Cookie: fresh.cookie } });

      expect(notDue.statusCode).toBe(200);
      expect(notDue.headers['set-cookie']).toBeUndefined();

      await makeDue(fresh.documentId);

      const res = await rq.get('/api/notes', { headers: { Cookie: fresh.cookie } });
      const cookie = (res.headers['set-cookie'] as string[]).find((value) =>
        value.startsWith('strapi.session_token=')
      ) as string;

      expect(res.statusCode).toBe(200);
      expect(cookie).toMatch(/Max-Age=\d+/i);
      expect(cookie).toMatch(/HttpOnly/i);
      expect(res.headers['cache-control']).toContain('no-store');
      expect(await expiresAtOf(fresh.documentId)).toBeGreaterThan(Date.now() + 6 * DAY);
      // and the cookie it sent is one that still works
      expect(
        (await rq.get('/api/notes', { headers: { Cookie: cookie.split(';')[0] } })).statusCode
      ).toBe(200);

      // A Bearer client is extended too, without a cookie it would not use
      const bearerUser = await signUp();

      await makeDue(bearerUser.documentId);

      const viaBearer = await rq.get('/api/notes', { headers: bearer(bearerUser.token) });

      expect(viaBearer.statusCode).toBe(200);
      expect(viaBearer.headers['set-cookie']).toBeUndefined();
      expect(await expiresAtOf(bearerUser.documentId)).toBeGreaterThan(Date.now() + 6 * DAY);
    });

    it('keeps API tokens working ahead of the strategy, with the permissions of the token and not of any role', async () => {
      // Seeded with the app: a full-access token and a custom one that holds `find` only
      const [{ accessKey: fullAccess }, { accessKey: findOnly }] = ctx.seeded.apiTokens;

      // A full-access token is let through everywhere, and is no end user: the context has the token
      expect((await as(fullAccess).get('/notes')).status).toBe(200);
      expect((await as(fullAccess).get(`/notes/${noteId}`)).status).toBe(200);

      const whoami = await as(fullAccess).get('/end-users-test/whoami');

      expect(whoami.status).toBe(200);
      expect(whoami.body.strategy).toBe('content-api-token');
      expect(whoami.body.user).toBeNull();
      expect(whoami.body.canFind).toBeNull();

      expect((await as(findOnly).get('/notes')).status).toBe(200);
      expect((await as(findOnly).get(`/notes/${noteId}`)).status).toBe(403);

      // Anything that is not a token is refused as any other unknown Bearer value is
      expect((await as(`${fullAccess}-x`).get('/notes')).status).toBe(401);
    });
  });
});
