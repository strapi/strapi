import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Data } from '@strapi/types';
import { queryDb, scaffoldPlugin, seed, stopAllServers } from '@strapi/tests-shared';

import { createClient, setupApp, type Client, type TestApp } from '../../../helpers';

let ctx: TestApp;

const baseTestUser = {
  password: 'Test1234!',
};

describe('Users & Permissions - Password updates revoke all refresh sessions', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'up-password-update-revokes-sessions',
      scaffold(app) {
        scaffoldPlugin(app, 'users-permissions', {
          config: { jwtManagement: 'refresh', sessions: { httpOnly: false } },
        });
      },
      seed: {},
    });
  });

  afterAll(stopAllServers);

  // Helper to create a user with unique credentials
  const createUser = async (prefix: string) => {
    const userInfo = {
      ...baseTestUser,
      username: `${prefix}-${Date.now()}`,
      email: `${prefix}-${Date.now()}@strapi.io`,
    };
    await seed(ctx.server, { users: [userInfo] });
    return userInfo;
  };

  // Helper to login and get tokens
  const loginUser = async (rqAuth: Client, email: string, password: string) => {
    const res = await rqAuth.post('/local', { body: { identifier: email, password } });
    expect(res.status).toBe(200);
    return {
      jwt: res.body.jwt,
      refreshToken: res.body.refreshToken,
    };
  };

  // Helper to verify refresh token works
  const verifyRefreshToken = async (rqAuth: Client, refreshToken: string, shouldWork: boolean) => {
    const res = await rqAuth.post('/refresh', { body: { refreshToken } });
    if (shouldWork) {
      expect(res.status).toBe(200);
    } else {
      expect(res.status).toBe(401);
      expect(res.body.error.message).toBe('Invalid refresh token');
    }
    return res;
  };

  describe.each([
    {
      name: 'password change',
      async performPasswordUpdate(
        _rqAuth: Client,
        user: { email: string; password: string },
        jwt: string,
        newPassword: string
      ) {
        const rqAuthed = createClient(ctx.server, { prefix: '/api/auth', token: jwt });
        const res = await rqAuthed.post('/change-password', {
          body: {
            currentPassword: user.password,
            password: newPassword,
            passwordConfirmation: newPassword,
          },
        });
        expect(res.status).toBe(200);
        expect(res.body.jwt).toEqual(expect.any(String));
        expect(res.body.refreshToken).toEqual(expect.any(String));
        return res.body.refreshToken as string;
      },
    },
    {
      name: 'password reset',
      async performPasswordUpdate(
        rqAuth: Client,
        user: { email: string; password: string },
        _jwt: string,
        newPassword: string
      ) {
        // Generate reset password token
        const resetPasswordToken = `reset-token-${Date.now()}`;
        const dbUser = await queryDb<{ id: Data.ID }>(
          ctx.server,
          'plugin::users-permissions.user',
          'findOne',
          { where: { email: user.email } }
        );

        await queryDb(ctx.server, 'plugin::users-permissions.user', 'update', {
          where: { id: dbUser.id },
          data: { resetPasswordToken },
        });

        // Reset password using the token
        const res = await rqAuth.post('/reset-password', {
          body: {
            code: resetPasswordToken,
            password: newPassword,
            passwordConfirmation: newPassword,
          },
        });
        expect(res.status).toBe(200);
        expect(res.body.jwt).toEqual(expect.any(String));
        expect(res.body.refreshToken).toEqual(expect.any(String));
        return res.body.refreshToken as string;
      },
    },
  ])('$name', ({ name, performPasswordUpdate }) => {
    test(`${name} invalidates all existing refresh tokens (multi-session scenario)`, async () => {
      const rqAuth = createClient(ctx.server, { prefix: '/api/auth' });
      const user = await createUser(`test-${name.replace(' ', '-')}-revoke`);

      // Create two sessions (simulating two devices)
      const session1 = await loginUser(rqAuth, user.email, user.password);
      const session2 = await loginUser(rqAuth, user.email, user.password);

      // Verify tokens are different
      expect(session1.refreshToken).not.toBe(session2.refreshToken);

      // Verify both refresh tokens work before password update. A refresh rotates the token:
      // each session's current token is the one it returns.
      const current1 = (await verifyRefreshToken(rqAuth, session1.refreshToken, true)).body
        .refreshToken;
      const current2 = (await verifyRefreshToken(rqAuth, session2.refreshToken, true)).body
        .refreshToken;

      // Perform password update
      const newPassword = 'NewPassword1234!';
      const newRefreshToken = await performPasswordUpdate(rqAuth, user, session1.jwt, newPassword);

      // Verify the NEW refresh token from password update works
      await verifyRefreshToken(rqAuth, newRefreshToken, true);

      // Verify the current refresh tokens of BOTH sessions are now invalid
      await verifyRefreshToken(rqAuth, current1, false);
      await verifyRefreshToken(rqAuth, current2, false);

      // Verify OLD refresh tokens from BOTH sessions are now invalid
      await verifyRefreshToken(rqAuth, session1.refreshToken, false);
      await verifyRefreshToken(rqAuth, session2.refreshToken, false);
    });

    test(`can login with new password after ${name}`, async () => {
      const rqAuth = createClient(ctx.server, { prefix: '/api/auth' });
      const user = await createUser(`test-${name.replace(' ', '-')}-login`);

      // Login to get JWT (needed for password change)
      const session = await loginUser(rqAuth, user.email, user.password);

      // Perform password update
      const newPassword = 'UpdatedPass1234!';
      await performPasswordUpdate(rqAuth, user, session.jwt, newPassword);

      // Verify can login with new password
      const reloginRes = await rqAuth.post('/local', {
        body: { identifier: user.email, password: newPassword },
      });
      expect(reloginRes.status).toBe(200);
      expect(reloginRes.body.jwt).toEqual(expect.any(String));
      expect(reloginRes.body.refreshToken).toEqual(expect.any(String));

      // Verify cannot login with old password
      const oldPasswordRes = await rqAuth.post('/local', {
        body: { identifier: user.email, password: user.password },
      });
      expect(oldPasswordRes.status).toBe(400);
    });
  });
});
