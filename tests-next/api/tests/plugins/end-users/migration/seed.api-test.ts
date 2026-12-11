/**
 * The harness every migration API file builds on: a project the Users & Permissions plugin itself
 * serves, and the same app booted again with the end-users plugin.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetDatabase, seedApp, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, createContentAPIClient, SUPER_ADMIN } from '../../../helpers';
import { bearer, TEST_PASSWORD } from '../utils/constants';
import { SEVERAL_BOOTS } from '../utils/migrate-kit';
import {
  scaffoldMigratedProject,
  setupUsersPermissionsProject,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

describe('users-permissions project seed', () => {
  let ctx: UsersPermissionsProjectApp;

  beforeAll(async () => {
    ctx = await setupUsersPermissionsProject({ name: 'end-users-migration-seed' });
  });

  afterAll(stopAllServers);

  it('seeds a project the users-permissions plugin itself serves', async () => {
    const rq = createContentAPIClient(ctx.server);
    const login = await rq.post('/auth/local', {
      body: { identifier: 'Alice', password: TEST_PASSWORD },
    });

    expect(login.status).toBe(200);

    const me = await rq.get('/users/me?populate=*', { headers: bearer(login.body.jwt) });

    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ id: ctx.project.users.alice.id, company: 'Acme' });
  });

  // The old harness shared one app between files and put its files back after each boot, which
  // this test checked. Here the app is the file's own: what is left to check is that the switch
  // to the end-users plugin boots, with the project's types pointing where a migration needs them.
  it(
    'boots the end-users plugin on the same app, without the Users & Permissions extension',
    async () => {
      await ctx.server.restart({
        async beforeStart() {
          // The seeded tables hold keys to up_users, which the start's drop of them does not cascade
          // over on Postgres: it starts on an empty database, as a fresh test app does
          await resetDatabase(ctx.app, ctx.database);
          scaffoldMigratedProject(ctx.app, ctx.project, {
            migration: { fromUsersPermissions: false },
          });
          await seedApp(ctx.app, { adminUsers: [SUPER_ADMIN] }, { database: ctx.database });
        },
      });

      const admin = await createAdminClient(ctx.server, SUPER_ADMIN);
      const contentTypes = await admin.get('/content-type-builder/content-types');

      expect(contentTypes.status).toBe(200);

      const uids = contentTypes.body.data.map(({ uid }: { uid: string }) => uid);

      expect(uids).toContain('plugin::end-users.user');
      expect(uids).not.toContain('plugin::users-permissions.user');

      const memo = contentTypes.body.data.find(
        ({ uid }: { uid: string }) => uid === 'api::memo.memo'
      );

      expect(memo.schema.attributes.author.target).toBe('plugin::end-users.user');
    },
    SEVERAL_BOOTS
  );
});
