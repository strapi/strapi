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

import { SEVERAL_BOOTS, stopsPartWay } from '../utils/migrate-kit';
import {
  setupUsersPermissionsProject,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

let ctx: UsersPermissionsProjectApp;

const kit = stopsPartWay(() => ctx);
const { counts, stepsDone, stopAt, finishes, resumes } = kit;

beforeAll(async () => {
  ctx = await setupUsersPermissionsProject({ name: 'end-users-migration-migrate-stops-staging' });
});

afterAll(stopAllServers);

describe('migration from users-permissions: a start that stops part way', () => {
  beforeAll(kit.measureReference);

  it(
    'finishes on the next start when the staging of the tables stopped',
    async () => {
      await resumes();
      await stopAt(/^(alter|rename) .*eu_stg_/is);
      // Before the first step was recorded, and nothing of the post-sync is there
      expect(await stepsDone()).not.toContain('pre-sync');
      expect((await counts()).profiles).toBe(0);
      await finishes();
    },
    SEVERAL_BOOTS
  );
});
