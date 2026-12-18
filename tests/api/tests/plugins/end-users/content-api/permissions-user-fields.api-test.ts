/**
 * What the Content API does for an end user, over REST, to the fields of the engine's user that no
 * write may set: the fields only Better Auth and the plugin write, the email (which changes through
 * `/change-email`), the identity fields under `is-self`, and the roles, in any form. They stay
 * editable in the Content Manager. The strategy is in `permissions-strategy`, the other writes in
 * the rest of the `permissions-*` files.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { bearer, USER_UID } from '../utils/constants';
import { defaultRole, permissionsKit, setupPermissionsApp } from '../utils/content-api-permissions';
import { IS_SELF, row, unconditioned } from '../utils/permissions';

let ctx: TestApp;

const { rq, data, reset, grant, createSignedInUser } = permissionsKit(() => ctx.server);

describe('end-users: the Content API rules, over REST', () => {
  beforeAll(async () => {
    ctx = await setupPermissionsApp({ name: 'permissions-user-fields' });
  });

  afterAll(stopAllServers);

  describe('the user fields a write never sets', () => {
    /** The fields only Better Auth and the plugin write, with a value a body could send */
    const ENGINE_OWNED: Record<string, unknown> = {
      emailVerified: true,
      twoFactorEnabled: true,
      banned: true,
      banReason: 'spam',
      banExpires: '2030-01-01T00:00:00.000Z',
    };

    /** The identity fields `is-self` locks: Better Auth's own endpoints change them */
    const IDENTITY: Record<string, unknown> = {
      email: 'changed@example.com',
      username: 'changed',
    };

    /** `user.update` on every field of any user: nothing but the engine-owned rule stands in the way */
    const UPDATE_ANY_USER = unconditioned(`${USER_UID}.update`, USER_UID, { fields: null });

    /** `user.update` on every field of the caller's own user, through is-self */
    const UPDATE_SELF = row(`${USER_UID}.update`, USER_UID, { fields: null }, [{ name: IS_SELF }]);

    let users = 0;
    let admin: Awaited<ReturnType<typeof createAdminClient>>;

    const signUp = () => {
      users += 1;

      return createSignedInUser(`user-fields-${users}@example.com`);
    };

    const stored = (documentId: string) =>
      data.db.query(USER_UID).findOne({ where: { documentId } });

    const putUser = (token: string, documentId: string, data: Record<string, unknown>) =>
      rq.put(`/api/users/${documentId}`, { headers: bearer(token), body: { data } });

    beforeAll(async () => {
      await reset();
      admin = await createAdminClient(ctx.server, SUPER_ADMIN);
    });

    it('answers 400 naming the field to PUT /api/users/:id of a role with user.update and fields: null, and changes nothing', async () => {
      await grant(UPDATE_ANY_USER);

      for (const field of Object.keys(ENGINE_OWNED)) {
        const me = await signUp();

        const before = await stored(me.documentId);

        const res = await putUser(me.token, me.documentId, {
          name: 'Renamed',
          [field]: ENGINE_OWNED[field],
        });

        expect({ field, status: res.statusCode }).toEqual({ field, status: 400 });
        expect(res.body.error).toMatchObject({
          name: 'ValidationError',
          message: `${field} can only be changed by the plugin`,
        });

        const after = await stored(me.documentId);

        expect(after[field]).toEqual(before[field]);
        expect(after.name).toBe(before.name);
      }

      // The rest of the user goes through: the grant itself works
      const me = await signUp();
      const res = await putUser(me.token, me.documentId, { name: 'Renamed' });

      expect(res.statusCode).toBe(200);
      expect((await stored(me.documentId)).name).toBe('Renamed');
    });

    it('answers 400 naming email, which changes only through /change-email, and changes nothing', async () => {
      await grant(UPDATE_ANY_USER);

      const me = await signUp();
      const before = await stored(me.documentId);
      const res = await putUser(me.token, me.documentId, { email: 'elsewhere@example.com' });

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatchObject({ name: 'ValidationError' });
      expect(res.body.error.message).toContain('email');
      expect(res.body.error.message).toContain('/change-email');
      expect((await stored(me.documentId)).email).toBe(before.email);
    });

    it('answers 400 naming an identity or engine-owned field under is-self, and to a body that gives the caller roles', async () => {
      await grant(UPDATE_SELF);

      for (const [field, value] of Object.entries({ ...IDENTITY, ...ENGINE_OWNED })) {
        const me = await signUp();

        const before = await stored(me.documentId);

        const res = await putUser(me.token, me.documentId, { [field]: value });

        expect({ field, status: res.statusCode }).toEqual({ field, status: 400 });
        expect(res.body.error.name).toBe('ValidationError');
        expect(res.body.error.message).toContain(field);

        expect((await stored(me.documentId))[field]).toEqual(before[field]);
      }

      // The role type is not theirs to read
      const me = await signUp();
      const authenticated = await defaultRole(ctx.server);

      const roles = await putUser(me.token, me.documentId, {
        roles: { connect: [authenticated.documentId] },
      });

      expect(roles.statusCode).toBe(400);
      expect(roles.body.error.name).toBe('ValidationError');
      expect(roles.body.error.message).toContain('roles');

      // The caller can change the rest of their own user
      const renamed = await putUser(me.token, me.documentId, { name: 'Self renamed' });

      expect(renamed.statusCode).toBe(200);
      expect((await stored(me.documentId)).name).toBe('Self renamed');
    });

    it('answers 400 naming roles to a user with user.update under is-self who PUTs their own user with roles in any form, and their roles stay unchanged', async () => {
      await grant(UPDATE_SELF);

      const me = await signUp();
      const authenticated = await defaultRole(ctx.server);
      const rolesOf = async (documentId: string) =>
        (await data.documents(USER_UID).findOne({ documentId, populate: { roles: true } })).roles
          .map((role: { documentId: string }) => role.documentId)
          .sort();
      const before = await rolesOf(me.documentId);

      const forms = [
        [authenticated.documentId],
        { connect: [authenticated.documentId] },
        { set: [{ documentId: authenticated.documentId }] },
        { disconnect: [authenticated.documentId] },
        [],
      ];

      for (const roles of forms) {
        const res = await putUser(me.token, me.documentId, { name: 'Renamed', roles });

        expect({ roles, status: res.statusCode }).toEqual({ roles, status: 400 });
        // Core's own input check answers first, in every form: `roles` is not a key a Content API
        // write may carry for this type. The plugin's validator ("roles can only be changed by the
        // plugin") is behind it, and its unit test covers its message
        expect(res.body.error).toMatchObject({
          name: 'ValidationError',
          message: 'Invalid key roles',
          details: { key: 'roles' },
        });

        expect(await rolesOf(me.documentId)).toEqual(before);
      }

      expect((await stored(me.documentId)).name).not.toBe('Renamed');
    });

    it('stays editable in the Content Manager: an administrator marks an email verified', async () => {
      const me = await signUp();

      expect((await stored(me.documentId)).emailVerified).toBe(false);

      const res = await admin.put(
        `/content-manager/collection-types/${USER_UID}/${me.documentId}`,
        {
          body: { emailVerified: true },
        }
      );

      expect(res.status).toBe(200);
      expect((await stored(me.documentId)).emailVerified).toBe(true);
    });
  });
});
