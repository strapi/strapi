import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { queryDb, seed, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

/**
 * Bulk delete of admin users (`POST /admin/users/batch-delete`) when some IDs do not exist.
 * Runs in CE and EE: each edition has its own `deleteByIds`.
 */
describe('Admin users batch delete with missing IDs (api)', () => {
  let ctx: TestApp;
  let rq: Client;

  const emailDomain = '@batch-delete-missing.test';
  const roleCode = 'batch_delete_missing_role';

  const createTestUser = async (name: string) => {
    const { adminUsers } = await seed(ctx.server, {
      adminUsers: [
        {
          email: `${name}${emailDomain}`,
          firstname: name,
          lastname: 'Doe',
          password: 'Password123',
          roles: [roleCode],
        },
      ],
    });
    return adminUsers[0];
  };

  const findTestUser = (id: Data.ID) =>
    queryDb(ctx.server, 'admin::user', 'findOne', { where: { id } });

  // An ID above every existing one, so no admin user has it
  const getMissingId = async () => {
    const [last] = await queryDb<Array<{ id: Data.ID }>>(ctx.server, 'admin::user', 'findMany', {
      orderBy: { id: 'desc' },
      limit: 1,
    });
    return Number(last.id) + 1000;
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-user-batch-delete',
      seed: {
        adminRoles: [
          {
            name: 'batch_delete_missing_role',
            code: roleCode,
            description: 'Only used by the batch delete with missing IDs test (api)',
          },
        ],
        adminUsers: [SUPER_ADMIN],
      },
    });
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  test('deletes the existing users and skips a missing ID', async () => {
    const first = await createTestUser('first');
    const second = await createTestUser('second');
    const missingId = await getMissingId();

    const res = await rq.post('/admin/users/batch-delete', {
      body: { ids: [first.id, missingId, second.id] },
    });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject([
      { id: first.id, email: first.email },
      { id: second.id, email: second.email },
    ]);
    expect(await findTestUser(first.id)).toBeNull();
    expect(await findTestUser(second.id)).toBeNull();
  });

  test('deletes nothing and returns an empty list when every ID is missing', async () => {
    const kept = await createTestUser('kept');
    const missingId = await getMissingId();

    const res = await rq.post('/admin/users/batch-delete', { body: { ids: [missingId] } });

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(await findTestUser(kept.id)).toMatchObject({ id: kept.id });
  });
});
