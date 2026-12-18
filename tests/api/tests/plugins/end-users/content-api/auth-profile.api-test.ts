/**
 * The signed-in user and their profile over the whole stack: `GET /api/users/me`, the Bearer token
 * Better Auth signs, the profile fields a sign-up carries, `/api/users/me/profile`, the routes no
 * role has by default, and `GET /api/end-users/permissions/me`. The other native endpoints are in
 * the other `auth-*` files of this folder.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { bearer, PROFILE_UID, USER_UID } from '../utils/constants';
import { endpointKit, setupEndpointsApp } from '../utils/content-api-auth';
import { resetRoles, setRolePermissions } from '../utils/end-users-fixtures';
import { DEFAULT_AUTHENTICATED_PERMISSIONS } from '../utils/permissions';

const SESSION_UID = 'plugin::end-users.session';
const TOKEN_NAME = 'end-users-auth-test';

let ctx: TestApp;

const { rq, data, count, signUp, signedUp, profileOf, setRegistrationFields } = endpointKit(
  () => ctx.server
);

describe('end-users: the plugin endpoints, over the whole stack', () => {
  beforeAll(async () => {
    ctx = await setupEndpointsApp('auth-profile', {
      seed: {
        adminUsers: [SUPER_ADMIN],
        apiTokens: [{ name: TOKEN_NAME, description: 'full access', type: 'full-access' }],
      },
    });
  });

  afterAll(stopAllServers);

  describe('the signed-in user and their profile', () => {
    it('answers GET /api/users/me with the user and nothing private about them', async () => {
      const { token, documentId, email } = await signedUp();

      const res = await rq.get('/api/users/me', { headers: bearer(token) });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toMatchObject({ documentId, email, name: 'Test' });

      // Moderation state is private, and so is the Better Auth role name
      for (const key of ['password', 'role', 'banned', 'banReason', 'banExpires']) {
        expect(res.body.data).not.toHaveProperty(key);
      }

      // What Better Auth's UI reads stays
      for (const key of ['emailVerified', 'twoFactorEnabled']) {
        expect(res.body.data).toHaveProperty(key);
      }

      // A token that names no session is a 401, and no credentials is a 403: Public is given nothing
      expect((await rq.get('/api/users/me', { headers: bearer('nope') })).statusCode).toBe(401);
      expect((await rq.get('/api/users/me')).statusCode).toBe(403);
      expect((await rq.get('/api/users/me/profile')).statusCode).toBe(403);
    });

    it('refuses the session token the database holds as a Bearer token: only the signed one is', async () => {
      const { token, documentId } = await signedUp();
      const [row] = (await data.db
        .query(SESSION_UID)
        .findMany({ where: { userId: documentId }, select: ['token'] })) as Array<{
        token: string;
      }>;

      expect(decodeURIComponent(token).startsWith(`${row.token}.`)).toBe(true);
      expect((await rq.get('/api/users/me', { headers: bearer(token) })).statusCode).toBe(200);
      expect((await rq.get('/api/users/me', { headers: bearer(row.token) })).statusCode).toBe(401);
      expect(
        (await rq.get('/api/auth/get-session', { headers: bearer(row.token) })).body
      ).toBeNull();
    });

    it('names its strategy end-users and leaves no single role on the user while compat is off', async () => {
      const { token } = await signedUp();

      const res = await rq.get('/api/end-users-test/strategy', { headers: bearer(token) });

      expect(res.statusCode).toBe(200);
      expect(res.body.name).toBe('end-users');
      expect(res.body).not.toHaveProperty('role');
    });

    it('writes the profile fields a sign-up carries only when the registration list allows them', async () => {
      await setRegistrationFields(['company', 'newsletter']);

      try {
        const { documentId, token } = await signedUp({ company: 'Acme', newsletter: true });
        const mine = await rq.get('/api/users/me/profile', { headers: bearer(token) });

        expect(mine.statusCode).toBe(200);
        expect(mine.body.data).toMatchObject({ company: 'Acme', newsletter: true });
        expect(await profileOf(documentId)).toHaveLength(1);

        // One that is not sent stays at its default
        const other = await signedUp({ company: 'Other' });

        expect((await profileOf(other.documentId))[0]).toMatchObject({
          company: 'Other',
          newsletter: false,
        });

        await setRegistrationFields(['company']);

        // Refused with a 400 that names the key, and no user made: a field that is not on the list,
        // a key that is no field of the profile, `user`, and the user fields Better Auth keeps out of
        // client input (the list cannot widen those)
        const refused: Array<[string, unknown]> = [
          ['newsletter', true],
          ['isAdmin', true],
          ['user', 'someone-else'],
          ['roles', true],
          ['banned', true],
          ['twoFactorEnabled', true],
          ['role', 'admin'],
          ['banReason', 'x'],
          ['emailVerified', true],
        ];

        for (const [key, value] of refused) {
          const email = `refused-${key}@example.com`;

          const res = await signUp(email, { [key]: value });

          const users = await count(USER_UID, { email });

          // The key goes along, so a failure names it
          expect({ key, status: res.statusCode, message: res.body.message, users }).toEqual({
            key,
            status: 400,
            message: `${key} is not allowed at sign-up`,
            users: 0,
          });
        }

        // A value the profile does not take
        const tooLong = await signUp('too-long@example.com', {
          company: 'a company name that is far too long',
        });

        expect(tooLong.statusCode).toBe(400);
        expect(await count(USER_UID, { email: 'too-long@example.com' })).toBe(0);

        // While the list is empty, which it is until an administrator sets it, every field is refused
        await setRegistrationFields([]);

        const empty = await signUp('empty-list@example.com', { company: 'Acme' });

        expect(empty.statusCode).toBe(400);
        expect(empty.body.message).toBe('company is not allowed at sign-up');
      } finally {
        await setRegistrationFields([]);
      }
    });

    it('reads and updates only the caller`s own profile through /me/profile', async () => {
      await setRegistrationFields(['company']);

      try {
        const a = await signedUp({ company: 'A Corp' });
        const b = await signedUp({ company: 'B Corp' });

        const own = await rq.get('/api/users/me/profile', { headers: bearer(a.token) });
        const other = await rq.get('/api/users/me/profile', { headers: bearer(b.token) });

        expect(own.body.data.company).toBe('A Corp');
        expect(other.body.data.company).toBe('B Corp');

        // Nothing the request says moves it to someone else's: a filter on the profile is not
        // applied (there is one profile to answer with), and a filter through the relation may be
        // refused
        const byCompany = await rq.get('/api/users/me/profile?filters[company]=B Corp', {
          headers: bearer(a.token),
        });
        const byUser = await rq.get(
          `/api/users/me/profile?filters[user][documentId]=${b.documentId}`,
          { headers: bearer(a.token) }
        );

        expect(byCompany.statusCode).toBe(200);
        expect(byCompany.body.data.company).toBe('A Corp');
        expect(byUser.body.data?.company).not.toBe('B Corp');

        const res = await rq.put('/api/users/me/profile', {
          headers: bearer(a.token),
          body: { data: { company: 'A Inc', newsletter: true } },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject({ company: 'A Inc', newsletter: true });
        expect((await profileOf(a.documentId))[0]).toMatchObject({
          company: 'A Inc',
          newsletter: true,
        });
        expect((await profileOf(b.documentId))[0]).toMatchObject({ company: 'B Corp' });

        // A profile.update row that lists fields limits what this route writes: `company` only
        await setRolePermissions(
          ctx.server,
          'authenticated',
          DEFAULT_AUTHENTICATED_PERMISSIONS.map((permission) =>
            permission.action === `${PROFILE_UID}.update`
              ? { ...permission, properties: { fields: ['company'] } }
              : permission
          )
        );

        try {
          const outside = await rq.put('/api/users/me/profile', {
            headers: bearer(a.token),
            body: { data: { newsletter: true } },
          });

          expect(outside.statusCode).toBe(400);
          expect(outside.body.error.message).toContain('newsletter');

          const inside = await rq.put('/api/users/me/profile', {
            headers: bearer(a.token),
            body: { data: { company: 'Acme' } },
          });

          expect(inside.statusCode).toBe(200);
          expect(inside.body.data.company).toBe('Acme');
        } finally {
          await resetRoles(ctx.server);
        }

        // It cannot be given away, and a field the profile does not have, a value it does not take
        // and a body with no data are refused
        const away = await rq.put('/api/users/me/profile', {
          headers: bearer(a.token),
          body: { data: { user: { connect: [b.documentId] }, company: 'Mine' } },
        });

        expect(away.statusCode).toBe(400);
        expect(await profileOf(a.documentId)).toHaveLength(1);
        expect(await profileOf(b.documentId)).toHaveLength(1);

        for (const body of [
          { data: { nope: 1 } },
          { data: { company: 'a company name that is far too long' } },
          {},
        ]) {
          const refused = await rq.put('/api/users/me/profile', { headers: bearer(a.token), body });

          expect({ body, status: refused.statusCode }).toEqual({ body, status: 400 });
        }
      } finally {
        await setRegistrationFields([]);
      }
    });

    it('answers 404 from /me/profile for a user who has no profile', async () => {
      const { documentId, token } = await signedUp();

      await data.db.query(PROFILE_UID).deleteMany({ where: {} });

      expect(await profileOf(documentId)).toHaveLength(0);
      expect((await rq.get('/api/users/me/profile', { headers: bearer(token) })).statusCode).toBe(
        404
      );
      expect(
        (
          await rq.put('/api/users/me/profile', {
            headers: bearer(token),
            body: { data: { company: 'x' } },
          })
        ).statusCode
      ).toBe(404);
    });

    it('gives no role the core routes of users or another user`s profile by default: 403 and 404', async () => {
      const a = await signedUp();
      const b = await signedUp();
      const [profile] = await profileOf(b.documentId);
      const headers = bearer(a.token);

      const answers = await Promise.all([
        rq.get('/api/users', { headers }),
        rq.get(`/api/users/${b.documentId}`, { headers }),
        rq.put(`/api/users/${b.documentId}`, { headers, body: { data: { name: 'Hacked' } } }),
        rq.delete(`/api/users/${b.documentId}`, { headers }),
        rq.get('/api/profiles', { headers }),
        rq.get(`/api/profiles/${profile.documentId}`, { headers }),
        rq.put(`/api/profiles/${profile.documentId}`, {
          headers,
          body: { data: { company: 'Hacked' } },
        }),
      ]);

      // The users' routes are no one's by default. The profiles' find, findOne and update are
      // Authenticated's, for the caller's own profile only: another user's is not found, and the
      // list holds the caller's own
      expect(answers.map((res) => res.statusCode)).toEqual([403, 403, 403, 403, 200, 404, 404]);
      expect(
        answers[4].body.data.map((entry: { documentId: string }) => entry.documentId)
      ).not.toContain(profile.documentId);
      expect((await data.documents(USER_UID).findOne({ documentId: b.documentId })).name).toBe(
        'Test'
      );
      expect((await profileOf(b.documentId))[0].company).toBe(profile.company);
    });
  });

  describe('GET /api/end-users/permissions/me', () => {
    const URL = '/api/end-users/permissions/me';

    it('describes Public as a role with no subjects, and a signed-in user by their default grants', async () => {
      const anonymous = await rq.get(URL);

      expect(anonymous.statusCode).toBe(200);
      expect(anonymous.body.data.roles.map((r: { type: string }) => r.type)).toEqual(['public']);
      expect(anonymous.body.data.subjects).toEqual({});

      const { token } = await signedUp();
      const res = await rq.get(URL, { headers: bearer(token) });

      expect(res.statusCode).toBe(200);

      const owned = {
        fields: null,
        conditions: ['plugin::end-users.is-owner'],
        populateDepth: null,
      };

      expect(res.body.data.subjects['plugin::end-users.profile']).toEqual({
        find: owned,
        findOne: owned,
        update: owned,
      });
      expect(res.body.data.roles).toEqual([
        { documentId: expect.any(String), name: 'Authenticated', type: 'authenticated' },
      ]);
      expect(res.body.data.routes).toEqual(
        expect.arrayContaining([
          'plugin::end-users.me.find',
          'plugin::end-users.me.findProfile',
          'plugin::end-users.me.updateProfile',
          'plugin::end-users.profile.find',
          'plugin::end-users.profile.findOne',
          'plugin::end-users.profile.update',
        ])
      );
    });

    it('answers a signed-in user whose roles grant nothing: the route needs no grant', async () => {
      await setRolePermissions(ctx.server, 'authenticated', []);

      try {
        const { token } = await signedUp();
        const res = await rq.get(URL, { headers: bearer(token) });

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual({
          roles: [{ documentId: expect.any(String), name: 'Authenticated', type: 'authenticated' }],
          routes: [],
          subjects: {},
        });
      } finally {
        await resetRoles(ctx.server);
      }
    });

    it('refuses an API token', async () => {
      const [{ accessKey }] = ctx.seeded.apiTokens;

      // A full-access token, seeded with the app
      expect(accessKey).toEqual(expect.any(String));

      const api = createContentAPIClient(ctx.server, { token: accessKey });

      expect((await api.get('/end-users/permissions/me')).status).toBe(403);
    });
  });
});
