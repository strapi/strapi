/**
 * The data move when a start stops part way: the start fails on one kind of SQL statement, then
 * starts again and finishes with what an uninterrupted start makes. This file is one share of
 * them; the others are `migrate-stops-*.api-test.ts`, each on a worker of its own, and what they
 * share is in `utils/migrate-kit.ts`.
 *
 * One app serves the file, started from the project it was set up with; each case seeds it again.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { insertInto, SEVERAL_BOOTS, stopsPartWay } from '../utils/migrate-kit';
import { migrate, migrateFails, migrationRecord } from '../utils/migration-app';
import {
  setupUsersPermissionsProject,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

let ctx: UsersPermissionsProjectApp;

const kit = stopsPartWay(() => ctx);
const { counts, stepsDone, heldClaim, stopAt, finishes, resumes } = kit;

beforeAll(async () => {
  ctx = await setupUsersPermissionsProject({
    name: 'end-users-migration-migrate-stops-claim-and-profiles',
  });
});

afterAll(stopAllServers);

describe('migration from users-permissions: a start that stops part way', () => {
  beforeAll(kit.measureReference);

  it(
    'gives the claim back when the pre-sync stops, so the next start goes ahead at once',
    async () => {
      await resumes();

      expect(await migrateFails(ctx, { failStatements: /^(alter|rename) .*eu_stg_/is })).toMatch(
        /injected stop/
      );

      // Read straight after the failed start: the release was waited for before the start failed,
      // not left to finish while the database closed
      expect(await heldClaim()).toBeNull();

      await migrate(ctx);

      expect(await migrationRecord(ctx.server)).toMatchObject({ status: 'completed', claim: null });
    },
    SEVERAL_BOOTS
  );

  it(
    'finishes on the next start when it stopped after the staging and before the profiles',
    async () => {
      await resumes();
      await stopAt(insertInto('eu_profiles'));

      expect(await stepsDone()).toEqual(expect.arrayContaining(['pre-sync', 'permissions']));
      expect(await stepsDone()).not.toContain('profiles');
      expect((await counts()).profiles).toBe(0);
      await finishes();
    },
    SEVERAL_BOOTS
  );
});
