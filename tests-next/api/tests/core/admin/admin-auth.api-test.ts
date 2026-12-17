import { createHash } from 'node:crypto';
import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  queryDb,
  runInServer,
  scaffoldServerScript,
  seed,
  stopAllServers,
} from '@strapi/tests-shared';

import { superAdminLoginInfo } from './utils/sessions';
import { createClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

const userUID: UID.ContentType = 'admin::user';

interface AdminUserRow {
  id: Data.ID;
  email: string;
  firstname: string;
  lastname: string;
  registrationToken: string | null;
}

const stringOrNull = () => expect.toBeOneOf([expect.any(String), null]);

describe('Admin Auth End to End', () => {
  let ctx: TestApp;
  let rq: Client;
  let roleId: Data.ID;

  /**
   * An admin user written straight to the database, without a password. A `registrationToken`
   * is stored the way the server stores one, as its sha256 with an expiry; the returned row
   * carries the plaintext, as the invitation link would.
   */
  const createUser = async (data: Record<string, unknown>) => {
    const { registrationToken = null, ...rest } = data as { registrationToken?: string | null };
    const row = await queryDb<AdminUserRow>(ctx.server, userUID, 'create', {
      data: {
        isActive: true,
        ...rest,
        ...(typeof registrationToken === 'string'
          ? {
              registrationToken: createHash('sha256').update(registrationToken).digest('hex'),
              registrationTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
            }
          : { registrationToken: null }),
      },
    });
    return { ...row, registrationToken };
  };

  const deleteUserById = (id: Data.ID) => queryDb(ctx.server, userUID, 'delete', { where: { id } });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-auth',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/admin-auth.js'));
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
        adminRoles: [
          {
            name: 'auth_test_role',
            description: 'Only used for auth crud test (api)',
          },
        ],
      },
    });
    rq = createClient(ctx.server);
    roleId = ctx.seeded.adminRoles[0].id;
  });

  afterAll(stopAllServers);

  describe('Login', () => {
    test('Can connect successfully', async () => {
      const res = await rq.post('/admin/login', { body: superAdminLoginInfo });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        token: expect.any(String),
        user: {
          firstname: stringOrNull(),
          lastname: stringOrNull(),
          username: stringOrNull(),
          email: expect.any(String),
          isActive: expect.any(Boolean),
        },
      });
    });

    test('Can login with password that no longer passes validation', async () => {
      // insert a user with a password that is over 72 bytes, which is not valid
      const longPassword = `aA1${'b'.repeat(100)}`;
      const someUser = {
        email: 'some-user@strapi.io',
        firstname: 'some',
        lastname: 'user',
        password: longPassword,
      };
      await seed(ctx.server, { adminUsers: [{ ...someUser, roles: [] }] });

      const res = await rq.post('/admin/login', {
        body: {
          email: someUser.email,
          password: longPassword,
        },
      });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        token: expect.any(String),
        user: {
          firstname: stringOrNull(),
          lastname: stringOrNull(),
          username: stringOrNull(),
          email: expect.any(String),
          isActive: expect.any(Boolean),
        },
      });
    });

    test('Fails on invalid password', async () => {
      const res = await rq.post('/admin/login', {
        body: {
          ...superAdminLoginInfo,
          password: 'wrongPassword',
        },
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        data: null,
        error: {
          status: 400,
          name: 'ApplicationError',
          message: 'Invalid credentials',
          details: {},
        },
      });
    });

    test('Fails on invalid email', async () => {
      const res = await rq.post('/admin/login', {
        body: {
          email: 'non-existent-user@strapi.io',
          password: 'pcw123',
        },
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        data: null,
        error: {
          status: 400,
          name: 'ApplicationError',
          message: 'Invalid credentials',
          details: {},
        },
      });
    });

    test('Fails on missing credentials', async () => {
      const res = await rq.post('/admin/login', {
        body: {
          email: 'non-existent-user@strapi.io',
        },
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        data: null,
        error: {
          status: 400,
          name: 'ApplicationError',
          message: 'Missing credentials',
          details: {},
        },
      });
    });
  });

  describe('GET /registration-info', () => {
    const registrationToken = 'foobar';
    let user: AdminUserRow;

    beforeAll(async () => {
      const userInfo = {
        email: 'test@strapi.io',
        firstname: 'test',
        lastname: 'strapi',
        roles: [roleId],
        registrationToken,
        isActive: false,
      };

      user = await createUser(userInfo);
    });

    afterAll(async () => {
      await deleteUserById(user.id);
    });

    test('Returns registration info', async () => {
      const res = await rq.get(`/admin/registration-info?registrationToken=${registrationToken}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: {
          email: user.email,
          firstname: user.firstname,
          lastname: user.lastname,
        },
      });
    });

    test('Fails on missing registration token', async () => {
      const res = await rq.get('/admin/registration-info');

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        data: null,
        error: {
          status: 400,
          details: {
            errors: [
              {
                message: 'registrationToken is a required field',
                name: 'ValidationError',
                path: ['registrationToken'],
              },
            ],
          },
          message: 'registrationToken is a required field',
          name: 'ValidationError',
        },
      });
    });

    test('Fails on invalid registration token. Without too much info', async () => {
      const res = await rq.get('/admin/registration-info?registrationToken=ABCD');

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        data: null,
        error: {
          status: 400,
          name: 'ValidationError',
          message: 'Invalid registrationToken',
          details: {},
        },
      });
    });
  });

  describe('GET /register', () => {
    let user: AdminUserRow;

    beforeEach(async () => {
      const userInfo = {
        email: 'test@strapi.io',
        firstname: 'test',
        lastname: 'strapi',
        registrationToken: 'foobar',
      };

      user = await createUser(userInfo);
    });

    afterEach(async () => {
      await deleteUserById(user.id);
    });

    test('Fails on missing payload', async () => {
      const res = await rq.post('/admin/register', {
        body: {
          userInfo: {},
        },
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        data: null,
        error: {
          status: 400,
          details: {
            errors: [
              {
                message: 'registrationToken is a required field',
                name: 'ValidationError',
                path: ['registrationToken'],
              },
              {
                message: 'userInfo.firstname is a required field',
                name: 'ValidationError',
                path: ['userInfo', 'firstname'],
              },
              {
                message: 'userInfo.password is a required field',
                name: 'ValidationError',
                path: ['userInfo', 'password'],
              },
            ],
          },
          message: '3 errors occurred',
          name: 'ValidationError',
        },
      });
    });

    test('Fails on invalid password', async () => {
      const res = await rq.post('/admin/register', {
        body: {
          registrationToken: user.registrationToken,
          userInfo: {
            firstname: 'test',
            lastname: 'Strapi',
            password: '123',
          },
        },
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        data: null,
        error: {
          status: 400,
          details: {
            errors: [
              {
                message: 'userInfo.password must be at least 8 characters',
                name: 'ValidationError',
                path: ['userInfo', 'password'],
                value: '123',
              },
              {
                message: 'userInfo.password must contain at least one lowercase character',
                name: 'ValidationError',
                path: ['userInfo', 'password'],
                value: '123',
              },
              {
                message: 'userInfo.password must contain at least one uppercase character',
                name: 'ValidationError',
                path: ['userInfo', 'password'],
                value: '123',
              },
            ],
          },
          message: '3 errors occurred',
          name: 'ValidationError',
        },
      });
    });

    test('Fails on password of 73 bytes', async () => {
      const password = `aA1${'b'.repeat(70)}`;
      const res = await rq.post('/admin/register', {
        body: {
          registrationToken: user.registrationToken,
          userInfo: {
            firstname: 'test',
            lastname: 'Strapi',
            password,
          },
        },
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        data: null,
        error: {
          status: 400,
          details: {
            errors: [
              {
                message: 'userInfo.password must be less than 73 bytes',
                name: 'ValidationError',
                value: password,
                path: ['userInfo', 'password'],
              },
            ],
          },
          message: 'userInfo.password must be less than 73 bytes',
          name: 'ValidationError',
        },
      });
    });

    test('Registers user correctly', async () => {
      const userRegistrationInfo = {
        firstname: 'test',
        lastname: 'Strapi',
        password: '1Test2azda3',
      };

      const res = await rq.post('/admin/register', {
        body: {
          registrationToken: user.registrationToken,
          userInfo: userRegistrationInfo,
        },
      });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        token: expect.any(String),
        user: {
          email: user.email,
          firstname: 'test',
          lastname: 'Strapi',
        },
      });

      expect(res.body.data.user.password === userRegistrationInfo.password).toBe(false);
    });
  });

  describe('GET /register-admin', () => {
    test('Fails on missing payload', async () => {
      const res = await rq.post('/admin/register-admin', { body: {} });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        data: null,
        error: {
          status: 400,
          details: {
            errors: [
              {
                message: 'email is a required field',
                name: 'ValidationError',
                path: ['email'],
              },
              {
                message: 'firstname is a required field',
                name: 'ValidationError',
                path: ['firstname'],
              },
              {
                message: 'password is a required field',
                name: 'ValidationError',
                path: ['password'],
              },
            ],
          },
          message: '3 errors occurred',
          name: 'ValidationError',
        },
      });
    });

    test('Fails on invalid password', async () => {
      const res = await rq.post('/admin/register-admin', {
        body: {
          email: 'test@strapi.io',
          firstname: 'test',
          lastname: 'Strapi',
          password: '123',
        },
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        data: null,
        error: {
          status: 400,
          details: {
            errors: [
              {
                message: 'password must be at least 8 characters',
                name: 'ValidationError',
                path: ['password'],
                value: '123',
              },
              {
                message: 'password must contain at least one lowercase character',
                name: 'ValidationError',
                path: ['password'],
                value: '123',
              },
              {
                message: 'password must contain at least one uppercase character',
                name: 'ValidationError',
                path: ['password'],
                value: '123',
              },
            ],
          },
          message: '3 errors occurred',
          name: 'ValidationError',
        },
      });
    });

    test('Fails if already a user', async () => {
      const userInfo = {
        email: 'test-admin@strapi.io',
        firstname: 'test',
        lastname: 'Strapi',
        password: '1Test2azda3',
      };

      const res = await rq.post('/admin/register-admin', { body: userInfo });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        data: null,
        error: {
          status: 400,
          name: 'ApplicationError',
          message: 'You cannot register a new super admin',
          details: {},
        },
      });
    });
  });

  describe('POST /forgot-password', () => {
    test('Always returns en empty response', async () => {
      await runInServer(ctx.server, 'admin-auth', 'stubForgotPassword');

      const res = await rq.post('/admin/forgot-password', {
        body: {
          email: SUPER_ADMIN.email,
        },
      });

      expect(res.status).toBe(204);
      expect(res.body).toBeNull();

      const nonExistentRes = await rq.post('/admin/forgot-password', {
        body: {
          email: 'email-do-not-exist@strapi.io',
        },
      });

      expect(nonExistentRes.status).toBe(204);
      expect(nonExistentRes.body).toBeNull();
    });
  });
});
