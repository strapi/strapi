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
import {
  setupUsersPermissionsProject,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

let ctx: UsersPermissionsProjectApp;

const kit = stopsPartWay(() => ctx);
const { counts, stepsDone, stopAt, finishes, resumes, reference } = kit;

beforeAll(async () => {
  ctx = await setupUsersPermissionsProject({
    name: 'end-users-migration-migrate-stops-copy-and-accounts',
  });
});

afterAll(stopAllServers);

describe('migration from users-permissions: a start that stops part way', () => {
  beforeAll(kit.measureReference);

  it(
    'finishes on the next start when the copy of a staged table stopped',
    async () => {
      await resumes();
      await stopAt(insertInto('eu_profiles_cmps'));
      expect(await stepsDone()).not.toContain('profiles');
      expect((await counts()).components).toBeLessThan(reference().components);
      await finishes();
    },
    SEVERAL_BOOTS
  );

  it(
    'finishes on the next start when it stopped between the accounts and the roles',
    async () => {
      await resumes();
      await stopAt(insertInto('eu_accounts'));
      expect(await stepsDone()).toContain('profiles');
      expect(await stepsDone()).not.toContain('accounts');
      expect((await counts()).accounts).toBeLessThan(reference().accounts);
      await finishes();
    },
    SEVERAL_BOOTS
  );
});
