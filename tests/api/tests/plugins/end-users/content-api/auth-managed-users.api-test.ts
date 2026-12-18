/**
 * A user the engine looks after, whichever way they were made: a new sign-up's roles, sign-up and
 * sign-in methods turned off in the settings, a user made in the Content Manager (the Document
 * Service), and what a password change, a ban or a delete does to their sessions and records.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { bearer, PROFILE_UID, TEST_PASSWORD as PASSWORD, USER_UID } from '../utils/constants';
import {
  ANOTHER_PASSWORD,
  attributesAndColumns,
  CHANGED_PASSWORD,
  createRole,
  endpointKit,
  setupEndpointsApp,
} from '../utils/content-api-auth';
import { setSettings } from '../utils/end-users-fixtures';

const ROLE_UID = 'plugin::end-users.role';
const SESSION_UID = 'plugin::end-users.session';
const ACCOUNT_UID = 'plugin::end-users.account';
const VERIFICATION_UID = 'plugin::end-users.verification';

let ctx: TestApp;

const { rq, data, count, signUp, signIn, signedUp, profileOf, rolesOf } = endpointKit(
  () => ctx.server
);

describe('end-users: the plugin endpoints, over the whole stack', () => {
  beforeAll(async () => {
    ctx = await setupEndpointsApp('auth-managed-users');
  });

  afterAll(stopAllServers);

  describe('a user the engine looks after, whichever way they were made', () => {
    it('declares none of the carried columns with compat off', async () => {
      const carried = ['password', 'provider', 'confirmed', 'blocked', 'confirmationToken'];
      const { attributes, columns } = await attributesAndColumns(ctx.server, USER_UID, 'eu_users');

      for (const name of carried) {
        expect(attributes).not.toContain(name);
      }

      for (const column of ['password', 'provider', 'confirmed', 'blocked', 'confirmation_token']) {
        expect(columns).not.toContain(column);
      }

      expect((await rq.get('/api/auth/email-confirmation?confirmation=x')).status).toBe(404);
    });

    it('gives a new sign-up the Authenticated role and never Public, and keeps the roles out of the answer', async () => {
      const up = await signUp('newbie@example.com');

      expect(up.statusCode).toBe(200);
      expect(up.body.user).not.toHaveProperty('roles');
      expect((await rolesOf(up.body.user.id)).map((role) => role.type)).toEqual(['authenticated']);
      expect(await data.documents(ROLE_UID).count({ filters: { type: 'public' } })).toBe(1);
    });

    it('gives a new sign-up every default role the settings name', async () => {
      const editors = await createRole(ctx.server, 'Editors');
      const authenticated = await data.db
        .query(ROLE_UID)
        .findOne({ where: { type: 'authenticated' } });

      await setSettings(ctx.server, {
        signUp: { defaultRoles: [authenticated.documentId, editors.documentId] },
      });

      try {
        const up = await signUp('two-roles@example.com');

        expect(up.statusCode).toBe(200);
        expect((await rolesOf(up.body.user.id)).map((role) => role.documentId).sort()).toEqual(
          [authenticated.documentId, editors.documentId].sort()
        );
      } finally {
        await setSettings(ctx.server, { signUp: { defaultRoles: [] } });
      }
    });

    it('refuses sign-up with 403 SIGN_UP_DISABLED when sign-up is off, and lets an existing user sign in', async () => {
      const existing = await signedUp();

      await setSettings(ctx.server, { signUp: { enabled: false } });

      try {
        const up = await signUp('late@example.com');

        expect(up.statusCode).toBe(403);
        expect(up.body.code).toBe('SIGN_UP_DISABLED');
        expect(await count(USER_UID, { email: 'late@example.com' })).toBe(0);
        expect((await signIn(existing.email)).statusCode).toBe(200);
      } finally {
        await setSettings(ctx.server, { signUp: { enabled: true } });
      }
    });

    it('answers 404 to the endpoints of a sign-in method turned off in the settings', async () => {
      await setSettings(ctx.server, { methods: { username: false } });

      try {
        const res = await rq.post('/api/auth/sign-in/username', {
          body: { username: 'nobody', password: PASSWORD },
        });

        expect(res.statusCode).toBe(404);
      } finally {
        await setSettings(ctx.server, { methods: { username: true } });
      }
    });

    it('lets a user created in the Content Manager sign in with the password it was made with', async () => {
      const created = await data
        .documents(USER_UID)
        .create({ data: { email: 'cm@example.com', name: 'CM', password: PASSWORD } });

      expect(created).not.toHaveProperty('password');
      expect((await signIn('cm@example.com')).statusCode).toBe(200);
      expect((await signIn('cm@example.com', ANOTHER_PASSWORD)).statusCode).toBe(401);

      // The engine's hash is on a credential account, never the password and never on the user row
      const account = await data.db
        .query(ACCOUNT_UID)
        .findOne({ where: { userId: created.documentId, providerId: 'credential' } });

      expect(account.password).toBeTruthy();
      expect(account.password).not.toBe(PASSWORD);

      // The user has the default role and a profile, as a sign-up would give them
      expect((await rolesOf(created.documentId)).map((role) => role.type)).toEqual([
        'authenticated',
      ]);
      expect(await profileOf(created.documentId)).toHaveLength(1);

      // A password the engine refuses leaves no user and no profile behind
      const profiles = await count(PROFILE_UID);

      await expect(
        data
          .documents(USER_UID)
          .create({ data: { email: 'cm-short@example.com', name: 'CM', password: 'short' } })
      ).rejects.toThrow(/at least \d+ characters/);
      expect(await count(USER_UID, { email: 'cm-short@example.com' })).toBe(0);
      expect(await count(PROFILE_UID)).toBe(profiles);

      // Made without a password, they cannot sign in with one yet
      const bare = await data
        .documents(USER_UID)
        .create({ data: { email: 'cm-bare@example.com', name: 'CM' } });

      expect(await count(ACCOUNT_UID, { userId: bare.documentId })).toBe(0);
      expect((await signIn('cm-bare@example.com')).statusCode).toBe(401);
    });

    it('signs a user out everywhere when their password changes or they are banned, and clears them away when they are deleted', async () => {
      const me = (token: string) => rq.get('/api/users/me', { headers: bearer(token) });

      // A new password: the old one stops working, and so does every session
      const changed = await signedUp();

      // A second session, on another device
      await signIn(changed.email);

      expect(await count(SESSION_UID, { userId: changed.documentId })).toBe(2);
      expect((await me(changed.token)).statusCode).toBe(200);

      await data.documents(USER_UID).update({
        documentId: changed.documentId,
        data: { password: CHANGED_PASSWORD },
      });

      expect(await count(SESSION_UID, { userId: changed.documentId })).toBe(0);
      expect((await me(changed.token)).statusCode).toBe(401);
      expect((await signIn(changed.email, CHANGED_PASSWORD)).statusCode).toBe(200);
      expect((await signIn(changed.email)).statusCode).toBe(401);

      // An update that sends no password, or an empty one, signs no one out
      const kept = await signedUp();

      await data.documents(USER_UID).update({
        documentId: kept.documentId,
        data: { name: 'Renamed', password: '' },
      });

      expect((await me(kept.token)).statusCode).toBe(200);
      expect((await signIn(kept.email)).statusCode).toBe(200);

      // A ban: the session is gone, so the next request is a 401, and the user cannot sign in again
      const banned = await signedUp();
      const bystander = await signedUp();

      await data
        .documents(USER_UID)
        .update({ documentId: banned.documentId, data: { banned: true, banReason: 'spam' } });

      expect(await count(SESSION_UID, { userId: banned.documentId })).toBe(0);
      expect((await me(banned.token)).statusCode).toBe(401);
      expect((await signIn(banned.email)).statusCode).toBe(403);
      expect((await me(bystander.token)).statusCode).toBe(200);

      // A delete takes the sessions, the accounts, the profile and the verification rows that hold
      // the user, and no one else's
      const gone = await signedUp();

      await data.db.query(VERIFICATION_UID).create({
        data: {
          identifier: `reset-password:gone-${gone.documentId}`,
          value: gone.documentId,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      await data.db.query(VERIFICATION_UID).create({
        data: {
          identifier: `reset-password:kept-${bystander.documentId}`,
          value: bystander.documentId,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });

      expect(await profileOf(gone.documentId)).toHaveLength(1);

      await data.documents(USER_UID).delete({ documentId: gone.documentId });

      expect(await count(SESSION_UID, { userId: gone.documentId })).toBe(0);
      expect(await count(ACCOUNT_UID, { userId: gone.documentId })).toBe(0);
      expect(await count(VERIFICATION_UID, { value: gone.documentId })).toBe(0);
      expect(await profileOf(gone.documentId)).toHaveLength(0);
      expect(await count(USER_UID, { documentId: gone.documentId })).toBe(0);
      expect((await me(gone.token)).statusCode).toBe(401);

      expect(await count(VERIFICATION_UID, { value: bystander.documentId })).toBe(1);
      expect(await count(ACCOUNT_UID, { userId: bystander.documentId })).toBeGreaterThan(0);
      expect(await profileOf(bystander.documentId)).toHaveLength(1);
      expect((await me(bystander.token)).statusCode).toBe(200);
    });
  });
});
