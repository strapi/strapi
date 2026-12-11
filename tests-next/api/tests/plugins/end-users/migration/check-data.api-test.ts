/**
 * Check mode over end-users data: a start in check mode refuses when the end-users tables hold
 * users. Split from `check-report.api-test.ts` so the two apps start on parallel workers.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { SEVERAL_BOOTS } from '../utils/migrate-kit';
import { checkModeFails, dbOf, migrate } from '../utils/migration-app';
import {
  setupUsersPermissionsProject,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

describe('migration from users-permissions: check mode over end-users data', () => {
  let ctx: UsersPermissionsProjectApp;

  beforeAll(async () => {
    ctx = await setupUsersPermissionsProject({ name: 'end-users-migration-check-data' });
  });

  afterAll(stopAllServers);

  it(
    'refuses to start when eu_users holds users, and drops nothing',
    async () => {
      await migrate(ctx);

      const users = () => dbOf(ctx).count('eu_users');
      const before = await users();

      expect(before).toBeGreaterThan(0);

      expect(await checkModeFails(ctx)).toMatch(/eu_users/);

      expect(await users()).toBe(before);
    },
    SEVERAL_BOOTS
  );
});
