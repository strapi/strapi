// Test a simple default API with no relations

import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Data } from '@strapi/types';
import { queryDb, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createContentAPIClient,
  setupApp,
  SUPER_ADMIN,
  userLogin,
  type Client,
  type TestApp,
} from '../../../helpers';
import { enableRoleActions } from './utils/role-permissions';

let ctx: TestApp;
let rq: Client;

const internals = {
  role: {
    name: 'Test Role',
    description: 'Some random test role',
  },
};
const data: { role: Record<string, unknown>; user: Record<string, unknown> } = {
  role: {},
  user: {},
};

describe('Users API', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'up-users-api',
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });
    rq = createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
  });

  afterAll(stopAllServers);

  test('Create and get Role', async () => {
    const createRes = await rq.post('/users-permissions/roles', {
      body: {
        ...internals.role,
        permissions: [],
      },
    });

    expect(createRes.status).toBe(200);
    expect(createRes.body).toMatchObject({ ok: true });

    const findRes = await rq.get('/users-permissions/roles');

    expect(findRes.status).toBe(200);
    expect(findRes.body.roles).toEqual(
      expect.arrayContaining([expect.objectContaining(internals.role)])
    );

    const { nb_users: _nbUsers, ...role } = findRes.body.roles.find(
      (r: { name: string }) => r.name === internals.role.name
    );

    expect(role).toMatchObject(internals.role);

    data.role = role;
  });

  test('Create User', async () => {
    const user = {
      username: 'User 1',
      email: 'user1@strapi.io',
      password: 'test1234',
      role: data.role.id,
    };

    const res = await rq.post('/users', { body: user });

    // check that password was hashed
    const userDb = await queryDb<{ password: string }>(
      ctx.server,
      'plugin::users-permissions.user',
      'findOne',
      { where: { email: user.email } }
    );

    expect(bcrypt.compareSync(user.password, userDb.password)).toBe(true);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      username: user.username,
      email: user.email,
      role: data.role,
    });

    data.user = res.body;
  });

  test('Updating unknown user returns 404', async () => {
    const res = await rq.put('/users/99999999', { body: {} });

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({
      error: {
        message: 'User not found',
        name: 'NotFoundError',
        status: 404,
      },
    });
  });

  describe('Read users', () => {
    test('without filter', async () => {
      const res = await rq.get('/users');

      const { status, body } = res;

      expect(status).toBe(200);
      expect(Array.isArray(body)).toBe(true);
      expect(body).toHaveLength(1);
      expect(body).toMatchObject([
        {
          id: expect.anything(),
          username: data.user.username,
          email: data.user.email,
        },
      ]);
    });

    test('with filter equals', async () => {
      const res = await rq.get('/users', {
        query: {
          filters: {
            username: 'User 1',
          },
        },
      });

      const { status, body } = res;

      expect(status).toBe(200);
      expect(Array.isArray(body)).toBe(true);
      expect(body).toHaveLength(1);
      expect(body).toMatchObject([
        {
          id: expect.anything(),
          username: data.user.username,
          email: data.user.email,
        },
      ]);
    });

    test('should populate role', async () => {
      const res = await rq.get('/users?populate=role');

      const { status, body } = res;

      expect(status).toBe(200);
      expect(Array.isArray(body)).toBe(true);
      expect(body).toHaveLength(1);
      expect(body).toMatchObject([
        {
          id: expect.anything(),
          username: data.user.username,
          email: data.user.email,
          role: data.role,
        },
      ]);
    });

    test('should not populate users in role', async () => {
      const res = await rq.get('/users?populate[role][populate][0]=users');

      const { status, body } = res;

      expect(status).toBe(200);
      expect(Array.isArray(body)).toBe(true);
      expect(body).toHaveLength(1);
      expect(body).toMatchObject([
        {
          id: expect.anything(),
          username: data.user.username,
          email: data.user.email,
          role: data.role,
        },
      ]);
      expect(body[0].role).not.toHaveProperty('users');
    });
  });

  describe('Read an user', () => {
    test('should populate role', async () => {
      const res = await rq.get(`/users/${data.user.id}?populate=role`);

      const { status, body } = res;

      expect(status).toBe(200);
      expect(body).toMatchObject({
        id: data.user.id,
        username: data.user.username,
        email: data.user.email,
        role: data.role,
      });
    });

    test('should not populate role', async () => {
      const res = await rq.get(`/users/${data.user.id}`);

      const { status, body } = res;

      expect(status).toBe(200);
      expect(body).toMatchObject({
        id: data.user.id,
        username: data.user.username,
        email: data.user.email,
      });
      expect(body).not.toHaveProperty('role');
    });

    test('should not populate users in role', async () => {
      const res = await rq.get(`/users/${data.user.id}?populate[role][populate][0]=users`);

      const { status, body } = res;

      expect(status).toBe(200);
      expect(body).toMatchObject({
        id: data.user.id,
        username: data.user.username,
        email: data.user.email,
        role: data.role,
      });
      expect(body.role).not.toHaveProperty('users');
    });
  });

  test('Delete user', async () => {
    const res = await rq.delete(`/users/${data.user.id}`);

    expect(res.status).toBe(200);
  });
});

describe('Users API private query params', () => {
  let authenticatedCtx: TestApp;
  let authenticatedRq: Client;
  let victimUser: { id: Data.ID };

  const attacker = {
    username: 'attacker',
    email: 'attacker@strapi.io',
    password: 'Test1234',
  };

  beforeAll(async () => {
    authenticatedCtx = await setupApp({
      name: 'up-users-api-private-query-params',
      seed: { adminUsers: [SUPER_ADMIN], users: [attacker] },
    });
    const { server } = authenticatedCtx;

    const adminRq = await createAdminClient(server, SUPER_ADMIN);
    await enableRoleActions(adminRq, 'authenticated', 'user', ['find', 'findOne', 'count']);

    const authenticatedRole = await queryDb<{ id: Data.ID }>(
      server,
      'plugin::users-permissions.role',
      'findOne',
      { where: { type: 'authenticated' } }
    );

    victimUser = await queryDb<{ id: Data.ID }>(
      server,
      'plugin::users-permissions.user',
      'create',
      {
        data: {
          username: 'victim',
          email: 'victim@strapi.io',
          password: 'Test1234',
          provider: 'local',
          confirmed: true,
          resetPasswordToken: 'private-reset-token',
          role: authenticatedRole.id,
        },
      }
    );

    const { jwt } = await userLogin(server, {
      identifier: attacker.email,
      password: attacker.password,
    });

    authenticatedRq = createContentAPIClient(server, { token: jwt });
  });

  afterAll(stopAllServers);

  test('does not allow top-level where to filter users by private reset password token', async () => {
    const baselineRes = await authenticatedRq.get('/users');

    expect(baselineRes.status).toBe(200);
    expect(baselineRes.body).toHaveLength(2);

    const oracleRes = await authenticatedRq.get('/users', {
      query: {
        where: {
          resetPasswordToken: {
            $startsWith: 'private-reset',
          },
        },
      },
    });

    expect(oracleRes.status).toBe(200);
    expect(oracleRes.body).toEqual(baselineRes.body);
  });

  test('does not allow top-level private attribute to filter users by reset password token', async () => {
    const baselineRes = await authenticatedRq.get('/users');

    expect(baselineRes.status).toBe(200);
    expect(baselineRes.body).toHaveLength(2);

    const oracleRes = await authenticatedRq.get('/users', {
      query: {
        resetPasswordToken: {
          $startsWith: 'private-reset',
        },
      },
    });

    expect(oracleRes.status).toBe(200);
    expect(oracleRes.body).toEqual(baselineRes.body);
  });

  test('does not allow top-level where to hide a user by private reset password token', async () => {
    const baselineRes = await authenticatedRq.get(`/users/${victimUser.id}`);

    expect(baselineRes.status).toBe(200);
    expect(baselineRes.body).toMatchObject({
      id: victimUser.id,
      email: 'victim@strapi.io',
    });

    const oracleRes = await authenticatedRq.get(`/users/${victimUser.id}`, {
      query: {
        where: {
          resetPasswordToken: {
            $startsWith: 'does-not-match',
          },
        },
      },
    });

    expect(oracleRes.status).toBe(200);
    expect(oracleRes.body).toEqual(baselineRes.body);
  });

  test('does not allow top-level where to hide the authenticated user by private reset password token', async () => {
    const baselineRes = await authenticatedRq.get('/users/me');

    expect(baselineRes.status).toBe(200);
    expect(baselineRes.body).toMatchObject({
      email: 'attacker@strapi.io',
    });

    const oracleRes = await authenticatedRq.get('/users/me', {
      query: {
        where: {
          resetPasswordToken: {
            $startsWith: 'private-reset',
          },
        },
      },
    });

    expect(oracleRes.status).toBe(200);
    expect(oracleRes.body).toEqual(baselineRes.body);
  });

  test('does not allow top-level private attribute to change the users count', async () => {
    const baselineRes = await authenticatedRq.get('/users/count');

    expect(baselineRes.status).toBe(200);
    expect(baselineRes.body).toBe(2);

    const oracleRes = await authenticatedRq.get('/users/count', {
      query: {
        resetPasswordToken: {
          $startsWith: 'private-reset',
        },
      },
    });

    expect(oracleRes.status).toBe(200);
    expect(oracleRes.body).toBe(baselineRes.body);
  });
});
