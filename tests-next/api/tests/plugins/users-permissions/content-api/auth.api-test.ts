import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { queryDb, seed, stopAllServers } from '@strapi/tests-shared';
import type { Data } from '@strapi/types';

import {
  createClient,
  request,
  setupApp,
  userLogin,
  type Client,
  type TestApp,
} from '../../../helpers';

let ctx: TestApp;
let rq: Client;

const internals = {
  user: {
    username: 'test',
    email: 'test@strapi.io',
    password: 'Test1234',
  },
  newPassword: 'Test12345',
};

const data: { user?: { id: Data.ID; email: string; username: string } } = {};

describe('Auth API', () => {
  beforeAll(async () => {
    ctx = await setupApp({ name: 'up-auth', seed: { users: [internals.user] } });

    const { jwt, user } = await userLogin(ctx.server, {
      identifier: internals.user.email,
      password: internals.user.password,
    });

    data.user = { id: user.id, email: user.email, username: internals.user.username };

    rq = createClient(ctx.server, { prefix: '/api/auth', token: jwt });
  });

  afterAll(stopAllServers);

  describe('Change Password', () => {
    test('Fails on unauthenticated request', async () => {
      const res = await request(ctx.server, '/api/auth/change-password', {
        method: 'POST',
        body: {},
      });

      expect(res.status).toBe(403);
      expect(res.body.error.name).toBe('ForbiddenError');
      expect(res.body.error.message).toBe('Forbidden');
    });

    test('Fails on invalid confirm password', async () => {
      const res = await rq.post('/change-password', {
        body: {
          password: 'newPassword',
          passwordConfirmation: 'somethingElse',
          currentPassword: internals.user.password,
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.name).toBe('ValidationError');
      expect(res.body.error.message).toBe('Passwords do not match');
    });

    test('Fails on invalid current password', async () => {
      const res = await rq.post('/change-password', {
        body: {
          password: 'newPassword',
          passwordConfirmation: 'newPassword',
          currentPassword: 'badPassword',
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.name).toBe('ValidationError');
      expect(res.body.error.message).toBe('The provided current password is invalid');
    });

    test('Fails when current and new password are the same', async () => {
      const res = await rq.post('/change-password', {
        body: {
          password: internals.user.password,
          passwordConfirmation: internals.user.password,
          currentPassword: internals.user.password,
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.name).toBe('ValidationError');
      expect(res.body.error.message).toBe(
        'Your new password must be different than your current password'
      );
    });

    test('Returns user info and jwt token on success', async () => {
      const res = await rq.post('/change-password', {
        body: {
          password: internals.newPassword,
          passwordConfirmation: internals.newPassword,
          currentPassword: internals.user.password,
        },
      });

      // check that password was hashed
      const user = await queryDb<{ password: string }>(
        ctx.server,
        'plugin::users-permissions.user',
        'findOne',
        {
          where: {
            email: internals.user.email.toLowerCase(),
          },
        }
      );
      expect(bcrypt.compareSync(internals.newPassword, user.password)).toBe(true);

      rq = createClient(ctx.server, { prefix: '/api/auth', token: res.body.jwt });

      // check results
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        jwt: expect.any(String),
        user: {
          id: data.user!.id,
          email: data.user!.email,
          username: data.user!.username,
        },
      });
    });

    test('Can login with new password after success', async () => {
      const rqAuth = createClient(ctx.server, { prefix: '/api/auth' });

      const res = await rqAuth.post('/local', {
        body: {
          identifier: internals.user.email,
          password: internals.newPassword,
        },
      });

      expect(res.status).toBe(200);
    });

    const cases = [
      {
        description: 'Password is exactly 73 bytes with valid ASCII characters',
        password: `a${'b'.repeat(100)}`, // 1 byte ('a') + 72 bytes ('b') = 73 bytes
        expectedStatus: 400,
        expectedMessage: 'Password must be less than 73 bytes',
      },
      {
        description: 'Password is 73 bytes but contains a character cut in half (UTF-8)',
        password: `a${'b'.repeat(100)}\uD83D`, // 1 byte ('a') + 70 bytes ('b') + 3 bytes for half of a surrogate pair
        expectedStatus: 400,
        expectedMessage: 'Password must be less than 73 bytes',
      },
    ];

    test.each(cases)('$description', async ({ password, expectedStatus, expectedMessage }) => {
      const res = await rq.post('/change-password', {
        body: {
          password,
          passwordConfirmation: password,
          currentPassword: internals.newPassword,
        },
      });

      expect(res.status).toBe(expectedStatus);
      expect(res.body.error.name).toBe('ValidationError');
      expect(res.body.error.message).toBe(expectedMessage);
    });
  });

  test('Can login with password that previously validated but is now too long', async () => {
    const longPassword = 'a'.repeat(100);
    const userInfo = {
      username: 'longPasswordUser',
      email: 'longpassworduser@strapi.io',
      password: longPassword,
    };

    const {
      users: [user],
    } = await seed(ctx.server, { users: [userInfo] });

    const rqAuth = createClient(ctx.server, { prefix: '/api/auth' });

    const res = await rqAuth.post('/local', {
      body: {
        identifier: user.email,
        password: longPassword,
      },
    });

    expect(res.status).toBe(200);
  });
});
