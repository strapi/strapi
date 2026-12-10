/**
 * `/api/users*` in the shapes Users & Permissions answered with, over the whole stack, while the
 * compatibility mode is on: a bare list, numeric ids next to the `documentId`s, the profile merged
 * into the user, and a `role` only where one is asked for.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { documents, queryDb, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';
import { bearer, PROFILE_UID, TEST_ORIGIN, USER_UID } from '../utils/constants';
import {
  createSignedInUser,
  emptyTables,
  resetRoles,
  scaffoldEndUsersFixtures,
  seedUpUser,
  setRolePermissions,
} from '../utils/end-users-fixtures';
import { NOTE_UID, scaffoldFixtureTypes } from '../utils/fixtures';
import {
  DEFAULT_AUTHENTICATED_PERMISSIONS,
  ENGINE_UIDS,
  unconditioned,
} from '../utils/permissions';
import { setupEndUsersApp } from '../utils/setup-end-users-app';

const SETTINGS = '/end-users/settings';
const ROLES = '/end-users/roles';
const ROLE_UID = 'plugin::end-users.role';
const ALL_USER_ACTIONS = ['find', 'findOne', 'create', 'update', 'delete', 'count'];

describe('end-users compat: users', () => {
  let ctx: TestApp;
  let rq: Client;
  let rqAdmin: Client;

  /** Authenticated keeps its defaults and is granted these actions on the user type. */
  const grant = (actions: string[], extra: ReturnType<typeof unconditioned>[] = []) =>
    setRolePermissions(ctx.server, 'authenticated', [
      ...DEFAULT_AUTHENTICATED_PERMISSIONS,
      ...actions.map((action) => unconditioned(`${USER_UID}.${action}`, USER_UID)),
      ...extra,
    ]);

  /** Signs a user up and gives the headers that act as them. */
  const signUp = async (email: string) => {
    const { token, documentId } = await createSignedInUser(rq, email);

    return { documentId, headers: bearer(token) };
  };

  const numericIdOf = async (documentId: string) =>
    (await queryDb<{ id: number }>(ctx.server, USER_UID, 'findOne', { where: { documentId } })).id;

  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'end-users-compat-users',
      pluginConfig: { compat: { usersPermissions: true }, trustedOrigins: [TEST_ORIGIN] },
      // `api::note.note`, whose `owner` is a relation to the user
      profileAttributes: { company: { type: 'string' } },
      seed: { adminUsers: [SUPER_ADMIN] },
      scaffold(app) {
        scaffoldEndUsersFixtures(app);
        scaffoldFixtureTypes(app);
      },
    });
    rq = createClient(ctx.server);
    rqAdmin = await createAdminClient(ctx.server, SUPER_ADMIN);

    const settings = await rqAdmin.put(SETTINGS, {
      body: {
        methods: { emailPassword: true, username: true },
        signUp: { enabled: true, requireEmailVerification: false, registrationFields: [] },
      },
    });

    expect(settings.status).toBe(200);
  });

  beforeEach(async () => {
    await emptyTables(ctx.server, [NOTE_UID, PROFILE_UID, ...ENGINE_UIDS]);
    await resetRoles(ctx.server);
  });

  afterAll(stopAllServers);

  it('shows the compat summary to an admin, without a secret', async () => {
    const res = await rqAdmin.get(SETTINGS);

    expect(res.status).toBe(200);
    expect(res.body.meta.config.compat).toMatchObject({
      usersPermissions: true,
      refresh: { enabled: false, httpOnly: false, cookieName: 'strapi_up_refresh' },
      connectProviders: [],
    });
    expect(JSON.stringify(res.body.meta.config.compat)).not.toMatch(/secret/i);
  });

  it('still answers the roles routes of the admin side', async () => {
    const res = await rqAdmin.get(ROLES);

    expect(res.status).toBe(200);
  });

  it('lists users as a bare array with numeric id and documentId and strips private fields', async () => {
    const caller = await signUp('lister@example.com');
    const seeded = await seedUpUser(ctx.server, { email: 'other@example.com', username: 'other' });

    await grant(['find']);

    const res = await rq.get('/api/users', { headers: caller.headers });

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(2);

    const other = res.body.find(
      (user: { email: string; documentId: string }) => user.email === 'other@example.com'
    );

    expect(other).toMatchObject({
      id: seeded.id,
      documentId: seeded.documentId,
      username: 'other',
      provider: 'local',
      confirmed: true,
      blocked: false,
    });

    for (const user of res.body) {
      for (const field of ['password', 'roles', 'emailVerified', 'banned', 'twoFactorEnabled']) {
        expect(user).not.toHaveProperty(field);
      }
    }
  });

  it('answers a bare number on /users/count', async () => {
    const caller = await signUp('counter@example.com');

    await seedUpUser(ctx.server, { email: 'counted@example.com' });
    await grant(['count']);

    const res = await rq.get('/api/users/count', { headers: caller.headers });

    expect(res.status).toBe(200);
    expect(res.body).toBe(2);
  });

  it('a role without the count action gets 403 on /users/count', async () => {
    const caller = await signUp('nocount@example.com');

    await grant(ALL_USER_ACTIONS.filter((action) => action !== 'count'));

    const res = await rq.get('/api/users/count', { headers: caller.headers });

    expect(res.status).toBe(403);
  });

  it('shows role only with populate=role on /users/me, as { id, name, description, type }', async () => {
    const caller = await signUp('me@example.com');

    const plain = await rq.get('/api/users/me', { headers: caller.headers });
    const populated = await rq.get('/api/users/me?populate=role', { headers: caller.headers });

    expect(plain.status).toBe(200);
    expect(plain.body).toMatchObject({ documentId: caller.documentId, email: 'me@example.com' });
    expect(plain.body).not.toHaveProperty('role');
    expect(populated.status).toBe(200);
    expect(Object.keys(populated.body.role).sort()).toEqual(['description', 'id', 'name', 'type']);
    expect(populated.body.role).toMatchObject({ name: 'Authenticated', type: 'authenticated' });
  });

  it('drops populate=role on /users for a caller the field rules do not let read roles', async () => {
    const caller = await signUp('byrole@example.com');

    await grant(['find']);

    const res = await rq.get('/api/users?populate=role', { headers: caller.headers });

    expect(res.status).toBe(200);
    expect(res.body[0]).not.toHaveProperty('role');
  });

  it('filters and populates by role on /users when the role is granted Find on the role type', async () => {
    const caller = await signUp('granted@example.com');

    await seedUpUser(ctx.server, { email: 'plain@example.com', username: 'plain' });
    await grant(['find'], [unconditioned(`${ROLE_UID}.find`, ROLE_UID)]);

    const populated = await rq.get('/api/users?populate=role', { headers: caller.headers });

    expect(populated.status).toBe(200);
    expect(
      populated.body.find(
        (user: { email: string; documentId: string }) => user.documentId === caller.documentId
      ).role
    ).toMatchObject({
      name: 'Authenticated',
      type: 'authenticated',
    });

    const filtered = await rq.get('/api/users?filters[role][type]=authenticated', {
      headers: caller.headers,
    });

    expect(filtered.status).toBe(200);
    expect(
      filtered.body.map((user: { email: string; documentId: string }) => user.documentId)
    ).toContain(caller.documentId);

    const none = await rq.get('/api/users?filters[role][type]=public', { headers: caller.headers });

    expect(none.status).toBe(200);
    expect(none.body).toEqual([]);
  });

  it('shows only the role fields the role type Find row lists', async () => {
    const caller = await signUp('limited@example.com');

    await grant(['find'], [unconditioned(`${ROLE_UID}.find`, ROLE_UID, { fields: ['name'] })]);

    const res = await rq.get('/api/users?populate=role', { headers: caller.headers });

    expect(res.status).toBe(200);
    expect(Object.keys(res.body[0].role).sort()).toEqual(['id', 'name']);
  });

  it('refuses filtering by role on /users without the role grant', async () => {
    const caller = await signUp('ungranted@example.com');

    await grant(['find']);

    const res = await rq.get('/api/users?filters[role][type]=authenticated', {
      headers: caller.headers,
    });

    expect(res.status).toBe(400);
  });

  it('merges profile fields into the user and writes them to the profile', async () => {
    const caller = await signUp('profiled@example.com');

    await grant(['findOne', 'update']);

    const updated = await rq.put(`/api/users/${caller.documentId}`, {
      headers: caller.headers,
      body: { company: 'Acme' },
    });

    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ documentId: caller.documentId, company: 'Acme' });

    const read = await rq.get(`/api/users/${caller.documentId}`, { headers: caller.headers });

    expect(read.body.company).toBe('Acme');

    const profile = await queryDb<{ company: string }>(ctx.server, PROFILE_UID, 'findOne', {
      where: { user: { documentId: caller.documentId } },
    });

    expect(profile.company).toBe('Acme');
  });

  it('resolves a numeric id and a documentId to the same user', async () => {
    const caller = await signUp('twice@example.com');

    await grant(['findOne']);

    const id = await numericIdOf(caller.documentId);
    const byId = await rq.get(`/api/users/${id}`, { headers: caller.headers });
    const byDocumentId = await rq.get(`/api/users/${caller.documentId}`, {
      headers: caller.headers,
    });

    expect(byId.status).toBe(200);
    expect(byId.body).toEqual(byDocumentId.body);
    expect(byId.body).toMatchObject({ id, documentId: caller.documentId });
  });

  it('creates a user with 201 and a bare user, and deletes it returning the user', async () => {
    const caller = await signUp('creator@example.com');

    await grant(['create', 'findOne', 'delete']);

    const created = await rq.post('/api/users', {
      headers: caller.headers,
      body: { email: 'Made@Example.com', username: 'made', password: 'Passw0rd!long' },
    });

    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      email: 'made@example.com',
      username: 'made',
      provider: 'local',
    });
    expect(created.body).not.toHaveProperty('data');

    const removed = await rq.delete(`/api/users/${created.body.id}`, { headers: caller.headers });

    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ documentId: created.body.documentId });

    const gone = await rq.get(`/api/users/${created.body.documentId}`, {
      headers: caller.headers,
    });

    expect(gone.status).toBe(404);
  });

  it('refuses role, confirmed, blocked and provider in a write, naming the field', async () => {
    const caller = await signUp('refuser@example.com');

    await grant(['update']);

    for (const field of ['role', 'confirmed', 'blocked', 'provider']) {
      const res = await rq.put(`/api/users/${caller.documentId}`, {
        headers: caller.headers,
        body: { [field]: field === 'provider' ? 'github' : 1 },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain(field);
    }
  });

  it('refuses an email in an update, naming it: an address changes only through /change-email', async () => {
    const caller = await signUp('keeps@example.com');

    await grant(['update', 'findOne']);

    const res = await rq.put(`/api/users/${caller.documentId}`, {
      headers: caller.headers,
      body: { email: 'moved@example.com' },
    });

    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('email');
    expect(res.body.error.message).toContain('/change-email');

    const read = await rq.get(`/api/users/${caller.documentId}`, { headers: caller.headers });

    expect(read.body.email).toBe('keeps@example.com');
  });

  it('refuses a password on update, naming it, and takes one on create', async () => {
    const caller = await signUp('passwords@example.com');

    await grant(['create', 'update', 'findOne']);

    const refused = await rq.put(`/api/users/${caller.documentId}`, {
      headers: caller.headers,
      body: { password: 'Passw0rd!changed' },
    });

    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toContain('password');

    const created = await rq.post('/api/users', {
      headers: caller.headers,
      body: { email: 'with-password@example.com', username: 'withpw', password: 'Passw0rd!long' },
    });

    expect(created.status).toBe(201);
  });

  it('counts the users that match the filters, under the count rules', async () => {
    const caller = await signUp('countfilter@example.com');

    await seedUpUser(ctx.server, { email: 'findme@example.com', username: 'findme' });
    await grant(['count']);

    const res = await rq.get('/api/users/count?filters[username][$eq]=findme', {
      headers: caller.headers,
    });

    expect(res.status).toBe(200);
    expect(res.body).toBe(1);
  });

  it('refuses to count by a field the caller cannot read through find', async () => {
    const caller = await signUp('oracle@example.com');

    await seedUpUser(ctx.server, { email: 'secret@example.com' });
    await grant(['count'], [unconditioned(`${USER_UID}.find`, USER_UID, { fields: ['username'] })]);

    const byEmail = await rq.get('/api/users/count?filters[email][$eq]=secret@example.com', {
      headers: caller.headers,
    });

    expect(byEmail.status).toBe(400);

    const byUsername = await rq.get('/api/users/count?filters[username][$notNull]=true', {
      headers: caller.headers,
    });

    expect(byUsername.status).toBe(200);
  });

  it('answers 400 for populate of a former inverse relation field', async () => {
    const caller = await signUp('inverse@example.com');

    await grant(['find']);

    // `notes` was the other side of a note's `owner` on a user of users-permissions; the user type
    // holds no such attribute now
    const res = await rq.get('/api/users?populate=notes', { headers: caller.headers });

    expect(res.status).toBe(400);
  });

  it('a relation from an app type to the user resolves', async () => {
    const caller = await signUp('related@example.com');
    const note = await documents<{ documentId: string }>(ctx.server, NOTE_UID, 'create', {
      data: { title: 'owned', owner: { connect: [{ documentId: caller.documentId }] } },
    });

    await grant(
      [],
      [
        unconditioned('api::note.note.findOne', NOTE_UID, { fields: ['title', 'owner'] }),
        unconditioned(`${USER_UID}.find`, USER_UID),
        unconditioned(`${USER_UID}.findOne`, USER_UID),
      ]
    );

    const res = await rq.get(`/api/notes/${note.documentId}?populate=owner`, {
      headers: caller.headers,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.owner).toMatchObject({ documentId: caller.documentId });
  });

  it('derives confirmed, blocked and provider from the stored fields', async () => {
    const caller = await signUp('deriver@example.com');
    const unconfirmed = await seedUpUser(ctx.server, {
      email: 'unconfirmed@example.com',
      confirmed: false,
    });
    const banned = await seedUpUser(ctx.server, { email: 'banned@example.com', blocked: true });
    const social = await seedUpUser(ctx.server, { email: 'social@example.com', credential: false });

    await queryDb(ctx.server, 'plugin::end-users.account', 'create', {
      data: {
        userId: social.documentId,
        providerId: 'github',
        accountId: 'github-account-1',
      },
    });
    await grant(['find']);

    const res = await rq.get('/api/users', { headers: caller.headers });
    const byEmail = (email: string) =>
      res.body.find((user: { email: string; documentId: string }) => user.email === email);

    expect(byEmail(unconfirmed.email)).toMatchObject({ confirmed: false, blocked: false });
    expect(byEmail(banned.email)).toMatchObject({ confirmed: true, blocked: true });
    expect(byEmail(social.email)).toMatchObject({ provider: 'github' });
    expect(byEmail('deriver@example.com')).toMatchObject({ provider: 'local' });
  });

  it('derives provider from the carried column for a user without an account', async () => {
    const caller = await signUp('carrier@example.com');
    const migrated = await seedUpUser(ctx.server, {
      email: 'migrated@example.com',
      credential: false,
    });

    await queryDb(ctx.server, USER_UID, 'update', {
      where: { documentId: migrated.documentId },
      data: { provider: 'google' },
    });
    await grant(['find']);

    const res = await rq.get('/api/users', { headers: caller.headers });
    const byEmail = (email: string) =>
      res.body.find((user: { email: string; documentId: string }) => user.email === email);

    expect(byEmail(migrated.email)).toMatchObject({ provider: 'google' });
    expect(byEmail('carrier@example.com')).toMatchObject({ provider: 'local' });
  });

  it('answers 404 on /api/users-permissions/roles and /permissions', async () => {
    const caller = await signUp('absent@example.com');

    for (const path of ['/api/users-permissions/roles', '/api/users-permissions/permissions']) {
      const res = await rq.get(path, { headers: caller.headers });

      expect(res.status).toBe(404);
    }
  });

  it('answers 404 for a missing user', async () => {
    const caller = await signUp('missing@example.com');

    await grant(['findOne', 'update', 'delete']);

    const missing = await numericIdOf(caller.documentId).then((id) => id + 1000);
    const read = await rq.get(`/api/users/${missing}`, { headers: caller.headers });
    const write = await rq.put(`/api/users/${missing}`, {
      headers: caller.headers,
      body: { username: 'nobody' },
    });
    const remove = await rq.delete(`/api/users/${missing}`, { headers: caller.headers });

    expect(read.status).toBe(404);
    expect(write.status).toBe(404);
    expect(remove.status).toBe(404);
  });
});
