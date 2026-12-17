import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  runInServer,
  scaffoldServerScript,
  seed,
  stopAllServers,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type Method,
  type Response,
  type TestApp,
} from '../../helpers';

type Body = Response['body'];

type Rq = (options: {
  url: string;
  method: Method;
  body?: unknown;
  qs?: Record<string, unknown>;
}) => Promise<{ statusCode: number; body: Body }>;

// The old suite's request helper: `{ url, method, body, qs }` in, `{ statusCode, body }` out.
const asRq =
  (client: Client): Rq =>
  async ({ url, method, body, qs }) => {
    const res = await client.request(url, { method, body, query: qs });
    return { statusCode: res.status, body: res.body };
  };

const omit = (value: Record<string, unknown>, keys: string[]) => {
  const result = { ...value };
  for (const key of keys) {
    delete result[key];
  }
  return result;
};

const omitTimestamps = (value: Record<string, unknown>) => omit(value, ['updatedAt', 'createdAt']);
const omitRegistrationToken = (value: Record<string, unknown>) =>
  omit(value, ['registrationToken']);

/**
 * == Test Suite Overview ==
 *
 * N°   Description
 * -------------------------------------------
 * 1.  Creates a user (wrong body)
 * 2.  Creates a user (successfully)
 * 3.  Creates users with superAdmin role (success)
 * 4.  Updates a user (wrong body)
 * 5.  Updates a user (successfully)
 * 6.  Finds a user (successfully)
 * 7.  Finds a list of users (contains user)
 * 8.  Deletes a user (successfully)
 * 9.  Deletes a user (not found)
 * 10. Deletes 2 super admin users (successfully)
 * 11. Deletes a super admin user (successfully)
 * 12. Deletes last super admin user (bad request)
 * 13. Deletes last super admin user in batch (bad request)
 * 14. Updates a user (not found)
 * 15. Finds a user (not found)
 * 16. Finds a list of users (missing user)
 * —   Concurrent role updates (join order gaps, regression #26131)
 */

describe('Admin User CRUD (api)', () => {
  let ctx: TestApp;
  let rq: Rq;

  // Local test data used across the test suite
  const testData: {
    firstSuperAdminUser: Body;
    otherSuperAdminUsers: Body[];
    user: Body;
    role: Body;
    superAdminRole: Body;
  } = {
    firstSuperAdminUser: undefined,
    otherSuperAdminUsers: [],
    user: undefined,
    role: undefined,
    superAdminRole: undefined,
  };

  const createRole = async (role: { name: string; description: string }) => {
    const { adminRoles } = await seed(ctx.server, { adminRoles: [role] });
    return adminRoles[0];
  };

  const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
    runInServer<T>(ctx.server, 'admin-user', action, args);

  // Initialization Actions
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-user',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/admin-user.js'));
      },
    });
    const client = await createAdminClient(ctx.server, SUPER_ADMIN);
    rq = asRq(client);

    testData.role = await createRole({
      name: 'user_test_role',
      description: 'Only used for user crud test (api)',
    });

    testData.firstSuperAdminUser = client.user;
    testData.superAdminRole = await queryDb(ctx.server, 'admin::role', 'findOne', {
      where: { code: 'strapi-super-admin' },
    });
  });

  // Cleanup actions
  afterAll(stopAllServers);

  test('1. Creates a user (wrong body)', async () => {
    const body = {
      firstname: 'user_tests-firstname',
      lastname: 'user_tests-lastname',
      roles: [testData.role.id],
    };

    const res = await rq({
      url: '/admin/users',
      method: 'POST',
      body,
    });

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      data: null,
      error: {
        details: {
          errors: [
            {
              message: 'email is a required field',
              name: 'ValidationError',
              path: ['email'],
            },
          ],
        },
        message: 'email is a required field',
        name: 'ValidationError',
        status: 400,
      },
    });
  });

  test('2. Creates a user (successfully)', async () => {
    const body = {
      email: 'uSer-tEsTs@strapi-e2e.com', // Tested with a camelCase email address
      firstname: 'user_tests-firstname',
      lastname: 'user_tests-lastname',
      roles: [testData.role.id],
    };

    const res = await rq({
      url: '/admin/users',
      method: 'POST',
      body,
      qs: {
        populate: ['roles'],
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.data).not.toBeNull();
    expect(res.body.data).toHaveProperty('registrationToken');

    // Using the created user as an example for the rest of the tests
    testData.user = omitRegistrationToken(res.body.data);
  });

  test('3. Creates users with superAdmin role (success)', async () => {
    const getBody = (index: number) => {
      return {
        email: `user-tests${index}@strapi-e2e.com`,
        firstname: 'user_tests-firstname',
        lastname: 'user_tests-lastname',
        roles: [testData.superAdminRole.id],
      };
    };

    for (let i = 0; i < 3; i += 1) {
      const res = await rq({
        url: '/admin/users',
        method: 'POST',
        body: getBody(i),
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.data).not.toBeNull();

      testData.otherSuperAdminUsers.push(omitRegistrationToken(res.body.data));
    }
  });

  test('4. Updates a user (wrong body)', async () => {
    const body = {
      email: 42,
    };

    const res = await rq({
      url: `/admin/users/${testData.user.id}`,
      method: 'PUT',
      body,
    });

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      data: null,
      error: {
        details: {
          errors: [
            {
              message: 'email must be a `string` type, but the final value was: `42`.',
              name: 'ValidationError',
              path: ['email'],
            },
          ],
        },
        message: 'email must be a `string` type, but the final value was: `42`.',
        name: 'ValidationError',
        status: 400,
      },
    });
  });

  test('5. Updates a user (successfully)', async () => {
    const body = {
      firstname: 'foobar',
    };

    const res = await rq({
      url: `/admin/users/${testData.user.id}`,
      method: 'PUT',
      body,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).not.toBeNull();
    expect(omitTimestamps(res.body.data)).toMatchObject({
      ...omitTimestamps(testData.user),
      ...body,
    });

    // Update the local copy of the user
    testData.user = res.body.data;
  });

  test('6. Finds a user (successfully)', async () => {
    const res = await rq({
      url: `/admin/users/${testData.user.id}`,
      method: 'GET',
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject(testData.user);
  });

  describe('7. Finds a list of users (contains user)', () => {
    const expectedBodyFormat = () => ({
      data: {
        pagination: {
          page: 1,
          pageSize: expect.any(Number),
          pageCount: expect.any(Number),
          total: expect.any(Number),
        },
        results: expect.any(Array),
      },
    });

    test('7.1. Using findPage', async () => {
      const res = await rq({
        // A filter, not a bare `email` param, which the list ignores: the first page alone holds
        // this user only while fewer than a page of users exist
        url: `/admin/users?filters[email][$eq]=${encodeURIComponent(testData.user.email)}`,
        method: 'GET',
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject(expectedBodyFormat());
      expect(res.body.data.results).toContainEqual(testData.user);
    });

    test('7.2. Using search', async () => {
      const res = await rq({
        url: `/admin/users?_q=${testData.user.email}`,
        method: 'GET',
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject(expectedBodyFormat());
      expect(res.body.data.results).toContainEqual(testData.user);
    });

    test.each([
      [
        'resetPasswordToken',
        { firstname: { resetPasswordToken: { $eq: 'x' } } },
        'resetPasswordToken',
      ],
      ['password', { firstname: { password: { $eq: 'x' } } }, 'password'],
      [
        'an attribute in an object operand',
        { firstname: { $eq: { resetPasswordToken: 'x' } } },
        'resetPasswordToken',
      ],
    ])('7.3. Rejects %s under firstname (bad request)', async (_, filters, key) => {
      const res = await rq({
        url: '/admin/users',
        method: 'GET',
        qs: { filters },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ValidationError',
        message: `Invalid key ${key} at firstname`,
      });
    });
  });

  test('8. Deletes a user (successfully)', async () => {
    const res = await rq({
      url: `/admin/users/${testData.user.id}`,
      method: 'DELETE',
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject(testData.user);
  });

  test('9. Deletes a user (not found)', async () => {
    const res = await rq({
      url: `/admin/users/${testData.user.id}`,
      method: 'DELETE',
    });

    expect(res.statusCode).toBe(404);
  });

  test('10. Deletes 2 super admin users (successfully)', async () => {
    const users = testData.otherSuperAdminUsers.splice(0, 2);
    const res = await rq({
      url: `/admin/users/batch-delete`,
      method: 'POST',
      body: {
        ids: users.map((u) => u.id),
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject(users);
  });

  test('11. Deletes a super admin user (successfully)', async () => {
    const user = testData.otherSuperAdminUsers.pop();
    const res = await rq({
      url: `/admin/users/${user.id}`,
      method: 'DELETE',
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject(user);
  });

  test('12. Deletes last super admin user (bad request)', async () => {
    const res = await rq({
      url: `/admin/users/${testData.firstSuperAdminUser.id}`,
      method: 'DELETE',
    });

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      data: null,
      error: {
        details: {},
        message: 'You must have at least one user with super admin role.',
        name: 'ValidationError',
        status: 400,
      },
    });
  });

  test('13. User can not delete themselves (bad request)', async () => {
    const res = await rq({
      url: `/admin/users/batch-delete`,
      method: 'POST',
      body: {
        ids: [testData.firstSuperAdminUser.id],
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      data: null,
      error: {
        details: {},
        message: 'You cannot delete your own user',
        name: 'ApplicationError',
        status: 400,
      },
    });
  });

  test('14. Updates a user (not found)', async () => {
    const body = {
      lastname: 'doe',
    };

    const res = await rq({
      url: `/admin/users/${testData.user.id}`,
      method: 'PUT',
      body,
    });

    expect(res.statusCode).toBe(404);
    expect(res.body).toMatchObject({
      error: {
        details: {},
        message: 'User does not exist',
        name: 'NotFoundError',
        status: 404,
      },
    });
  });

  test('15. Finds a user (not found)', async () => {
    const res = await rq({
      url: `/admin/users/${testData.user.id}`,
      method: 'GET',
    });

    expect(res.statusCode).toBe(404);
    expect(res.body).toMatchObject({
      error: {
        details: {},
        message: 'User does not exist',
        name: 'NotFoundError',
        status: 404,
      },
    });
  });

  test('16. Finds a list of users (missing user)', async () => {
    const res = await rq({
      url: `/admin/users`,
      method: 'GET',
      qs: {
        filters: {
          username: testData.user.username,
        },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      pagination: {
        page: 1,
        pageSize: expect.any(Number),
        pageCount: expect.any(Number),
        total: expect.any(Number),
      },
      results: expect.any(Array),
    });
    expect(res.body.data.results).toHaveLength(0);
  });

  describe('Concurrent admin user role updates (regression #26131)', () => {
    const concurrencyData: {
      users: Body[];
      sharedRole: Body;
      keepRole: Body;
    } = {
      users: [],
      sharedRole: undefined,
      keepRole: undefined,
    };

    const createAdminUser = async ({ email, roles }: { email: string; roles: Data.ID[] }) => {
      const res = await rq({
        url: '/admin/users',
        method: 'POST',
        body: {
          email,
          firstname: 'concurrency',
          lastname: 'test',
          roles,
        },
      });

      expect(res.statusCode).toBe(201);
      return res.body.data;
    };

    const updateAdminUserRoles = async (id: Data.ID, roles: Data.ID[]) => {
      return rq({
        url: `/admin/users/${id}`,
        method: 'PUT',
        body: { roles },
      });
    };

    const getSharedRoleRows = () =>
      run<Array<{ id: Data.ID; order: unknown }>>('roleUserRows', {
        roleId: concurrencyData.sharedRole.id,
      });

    const forceGapInSharedRoleOrder = async () => {
      const rows = await getSharedRoleRows();

      expect(rows).toHaveLength(2);

      const firstOrder = Number(rows[0].order);
      const secondOrder = Number(rows[1].order);

      if (secondOrder !== firstOrder + 2) {
        await run('setRoleUserOrder', { rowId: rows[1].id, order: firstOrder + 2 });
      }

      const updatedRows = await getSharedRoleRows();

      const updatedOrders = updatedRows.map((row) => Number(row.order));
      expect(updatedOrders).toEqual([firstOrder, firstOrder + 2]);
    };

    beforeAll(async () => {
      const timestamp = Date.now();
      concurrencyData.sharedRole = await createRole({
        name: `concurrency-shared-role-${timestamp}`,
        description: 'Role shared by users in concurrent update test',
      });
      concurrencyData.keepRole = await createRole({
        name: `concurrency-keep-role-${timestamp}`,
        description: 'Role that keeps users assigned while shared role is removed',
      });
      const userA = await createAdminUser({
        email: `concurrency-user-a-${timestamp}@strapi.io`,
        roles: [concurrencyData.sharedRole.id, concurrencyData.keepRole.id],
      });
      const userB = await createAdminUser({
        email: `concurrency-user-b-${timestamp}@strapi.io`,
        roles: [concurrencyData.sharedRole.id, concurrencyData.keepRole.id],
      });

      concurrencyData.users.push(userA, userB);
    });

    test('concurrent role removals succeed when join order has gaps', async () => {
      const [userA, userB] = concurrencyData.users;

      const removeSharedRes = await updateAdminUserRoles(userB.id, [concurrencyData.keepRole.id]);
      expect(removeSharedRes.statusCode).toBe(200);

      const addSharedBackRes = await updateAdminUserRoles(userB.id, [
        concurrencyData.sharedRole.id,
        concurrencyData.keepRole.id,
      ]);
      expect(addSharedBackRes.statusCode).toBe(200);
      await forceGapInSharedRoleOrder();

      for (let attempt = 0; attempt < 8; attempt += 1) {
        const [removeARes, removeBRes] = await Promise.all([
          updateAdminUserRoles(userA.id, [concurrencyData.keepRole.id]),
          updateAdminUserRoles(userB.id, [concurrencyData.keepRole.id]),
        ]);

        expect(removeARes.statusCode).toBe(200);
        expect(removeBRes.statusCode).toBe(200);

        const [addARes, addBRes] = await Promise.all([
          updateAdminUserRoles(userA.id, [
            concurrencyData.sharedRole.id,
            concurrencyData.keepRole.id,
          ]),
          updateAdminUserRoles(userB.id, [
            concurrencyData.sharedRole.id,
            concurrencyData.keepRole.id,
          ]),
        ]);

        expect(addARes.statusCode).toBe(200);
        expect(addBRes.statusCode).toBe(200);

        await forceGapInSharedRoleOrder();
      }
    });
  });
});
